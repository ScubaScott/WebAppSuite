// Plate Log module v0.1: the daily food log.
// A day pager (swipe left or right, or use the arrows) shows one day at a time with all four meals and the day's totals in
// the standard nutrient display; a date picker jumps to any day and Today comes back. Each meal has an Add button that opens
// Lookup (camera scanner started) aimed at that day and meal. Entries are one static point-in-time record each (see
// js/log-core.js): there are no source ids and nothing stored here is ever used as lookup data. Tapping an entry opens its
// detail with Move, Change amount (a new lookup that replaces it), Search again and Delete.
// The module offers two services to Lookup through the shell: log.add (the Add to log sheet for a looked-up item) and
// log.quick (the Quick add sheet). The selected day is kept in the address as #/log/YYYY-MM-DD.
// Needs js/units.js, nutrients.js, food.js, nutrient-view.js, log-core.js, store.js and shell.js.
// All text is inserted with textContent.

const LOG_VERSION = '0.1';

(function () {
  'use strict';

  var C = PlateLogCore;
  var N = PlateNutrients;
  var QUICK_LABELS = {
    calories: 'Calories (kcal)', protein: 'Protein (g)', carbs_total: 'Total carbohydrate (g)', fat: 'Total fat (g)',
    saturated_fat: 'Saturated fat (g)', sugars: 'Total sugars (g)', fiber: 'Fiber (g)', sodium: 'Sodium (mg)'
  };
  var SETTLE_MS = 140;                  // scroll quiet time that counts as "the swipe finished" where scrollend is missing

  /** Creates an element with optional class and text. */
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function today() { return C.dayKey(new Date()); }

  /** Calories text for an entry or a sum: "420 kcal", or "– kcal" when the source gave none. */
  function kcalText(value) { return (typeof value === 'number' ? Math.round(value) : '–') + ' kcal'; }

  /* ----------------------------------------------------------------- sheets */

  /**
   * Opens a themed modal sheet. build(body, close) fills the sheet; close(result) removes it and resolves the promise.
   * Escape or a tap outside the sheet closes it with undefined.
   */
  function openSheet(title, build) {
    return new Promise(function (resolve) {
      var dialog = el('dialog', 'log-sheet');
      var body = el('div', 'log-sheet__body');
      body.appendChild(el('h2', 'log-sheet__title', title));
      dialog.appendChild(body);
      var done = false;
      function close(result) {
        if (done) return;
        done = true;
        if (dialog.open) dialog.close();
        dialog.remove();
        resolve(result);
      }
      dialog.addEventListener('cancel', function (e) { e.preventDefault(); close(undefined); });
      dialog.addEventListener('click', function (e) { if (e.target === dialog) close(undefined); });
      build(body, close);
      document.body.appendChild(dialog);
      if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
    });
  }

  /** A labelled text input; returns { wrap, input }. */
  function field(labelText, id, options) {
    var wrap = el('div', 'log-field');
    var label = el('label', 'field-label', labelText);
    label.setAttribute('for', id);
    var input = el('input', 'text-input');
    input.id = id;
    input.type = 'text';
    input.autocomplete = 'off';
    Object.keys(options || {}).forEach(function (k) { input[k] = options[k]; });
    var error = el('p', 'log-field__error');
    error.hidden = true;
    wrap.append(label, input, error);
    return { wrap: wrap, input: input, error: error };
  }

  function setFieldError(f, message) {
    f.error.textContent = message || '';
    f.error.hidden = !message;
  }

  /** Meal chips and a date input; returns { node, getMeal(), getDay() }. */
  function mealAndDay(initialMeal, initialDay, idPrefix) {
    var node = el('div', 'log-where');
    var meal = initialMeal;
    node.appendChild(el('p', 'field-label', 'Meal'));
    var chips = el('div', 'nv-chips');
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', 'Meal');
    function draw() {
      chips.textContent = '';
      C.MEALS.forEach(function (m) {
        var b = el('button', 'nv-chip' + (m.id === meal ? ' is-selected' : ''), m.label);
        b.type = 'button';
        b.setAttribute('aria-pressed', m.id === meal ? 'true' : 'false');
        b.addEventListener('click', function () { meal = m.id; draw(); });
        chips.appendChild(b);
      });
    }
    draw();
    node.appendChild(chips);
    var label = el('label', 'field-label', 'Day');
    label.setAttribute('for', idPrefix + 'Day');
    var date = el('input', 'text-input');
    date.type = 'date';
    date.id = idPrefix + 'Day';
    date.value = initialDay;
    node.append(label, date);
    return { node: node, getMeal: function () { return meal; }, getDay: function () { return date.value; }, dateInput: date };
  }

  /** Saves an entry through the store, then opens the Log on its day. Resolves true. */
  function saveAndShow(entry) {
    return PlateStore.put('log_entries', entry).then(function () {
      PlateShell.go('log', null, entry.date);
      return true;
    });
  }

  /* ---------------------------------------------------------------- services */

  /** The Add to log sheet for a looked-up item. opts: { food, resolved, context }. Resolves true when saved. */
  function addService(opts) {
    var ctx = opts.context;
    var replacing = !!(ctx && ctx.mode === 'replace');
    var defaultMeal = ctx && ctx.meal ? ctx.meal : C.mealForHour(new Date().getHours());
    var defaultDay = ctx && ctx.date ? ctx.date : today();
    return openSheet(replacing ? 'Save change' : 'Add to log', function (body, close) {
      var name = field('Name', 'logName', { maxLength: C.NAME_MAX });
      name.input.value = C.displayName(opts.food);
      body.appendChild(name.wrap);
      var kcal = opts.resolved.nutrients ? opts.resolved.nutrients.calories : null;
      body.appendChild(el('p', 'muted small', opts.resolved.how + ' · ' + kcalText(kcal)));
      if (opts.resolved.estimate) body.appendChild(el('p', 'muted small', 'This amount uses an estimate of the item\'s density, so the numbers are approximate.'));
      var where = mealAndDay(defaultMeal, defaultDay, 'logAdd');
      body.appendChild(where.node);
      var message = el('p', 'form-message form-message--error');
      message.hidden = true;
      var row = el('div', 'log-sheet__actions');
      var save = el('button', 'btn btn--primary', replacing ? 'Save change' : 'Add');
      save.type = 'button';
      var cancel = el('button', 'btn', 'Cancel');
      cancel.type = 'button';
      row.append(save, cancel);
      body.append(message, row);
      cancel.addEventListener('click', function () { close(false); });
      save.addEventListener('click', function () {
        var built = C.buildEntry(opts.food, opts.resolved, {
          id: replacing ? ctx.entryId : PlateStore.uuid(), createdAt: replacing ? ctx.createdAt : undefined,
          now: PlateStore.nowIso(), date: where.getDay(), meal: where.getMeal(), name: name.input.value
        });
        if (!built.ok) { message.textContent = built.error; message.hidden = false; return; }
        save.disabled = true;
        saveAndShow(built.entry).then(function () { close(true); });
      });
    }).then(function (done) { return !!done; });
  }

  /**
   * The Quick add sheet. opts: { context } for a new entry, or { entry } to edit a Quick-add entry's numbers.
   * Resolves true when saved.
   */
  function quickService(opts) {
    var existing = opts && opts.entry ? opts.entry : null;
    var ctx = opts && opts.context;
    var defaultMeal = existing ? existing.meal : (ctx && ctx.meal ? ctx.meal : C.mealForHour(new Date().getHours()));
    var defaultDay = existing ? existing.date : (ctx && ctx.date ? ctx.date : today());
    return openSheet(existing ? 'Edit quick add' : 'Quick add', function (body, close) {
      var name = field('Name', 'quickName', { maxLength: C.NAME_MAX, placeholder: 'e.g. Protein bar' });
      if (existing) name.input.value = existing.name;
      body.appendChild(name.wrap);
      var general = el('p', 'form-message form-message--error');
      general.hidden = true;
      var fields = {};
      var grid = el('div', 'log-quick-grid');
      C.QUICK_FIELDS.forEach(function (k) {
        var f = field(QUICK_LABELS[k], 'quick_' + k, { inputMode: 'decimal' });
        if (existing && existing.nutrients && typeof existing.nutrients[k] === 'number') f.input.value = String(existing.nutrients[k]);
        fields[k] = f;
        grid.appendChild(f.wrap);
      });
      body.append(grid, general);
      var where = mealAndDay(defaultMeal, defaultDay, 'quick');
      body.appendChild(where.node);
      var row = el('div', 'log-sheet__actions');
      var save = el('button', 'btn btn--primary', existing ? 'Save change' : 'Add');
      save.type = 'button';
      var cancel = el('button', 'btn', 'Cancel');
      cancel.type = 'button';
      row.append(save, cancel);
      body.appendChild(row);
      cancel.addEventListener('click', function () { close(false); });
      save.addEventListener('click', function () {
        var values = {};
        C.QUICK_FIELDS.forEach(function (k) { values[k] = fields[k].input.value; });
        var built = C.quickEntry({ name: name.input.value, values: values }, {
          id: existing ? existing.id : PlateStore.uuid(), createdAt: existing ? existing.created_at : undefined,
          now: PlateStore.nowIso(), date: where.getDay(), meal: where.getMeal()
        });
        setFieldError(name, built.ok ? '' : built.errors.name);
        C.QUICK_FIELDS.forEach(function (k) { setFieldError(fields[k], built.ok ? '' : built.errors[k]); });
        var text = built.ok ? '' : (built.errors.values || built.errors.general || '');
        general.textContent = text;
        general.hidden = !text;
        if (!built.ok) return;
        save.disabled = true;
        saveAndShow(built.entry).then(function () { close(true); });
      });
    }).then(function (done) { return !!done; });
  }

  /* ------------------------------------------------------------------ module */

  function render(container, shell) {
    var all = [];                       // live entries from the store
    var day = today();                  // the selected day
    var panelDays = [];                 // the three days now in the DOM (previous, selected, next)
    var settling = false;               // true while the strip is being re-centered after a swipe
    var settleTimer = null;

    // ---- Toolbar ----
    var toolbar = el('div', 'log-toolbar');
    var prevBtn = el('button', 'btn log-toolbar__nav', '‹');
    prevBtn.type = 'button';
    prevBtn.setAttribute('aria-label', 'Previous day');
    var picker = el('input', 'text-input log-toolbar__date');
    picker.type = 'date';
    picker.setAttribute('aria-label', 'Jump to a day');
    var nextBtn = el('button', 'btn log-toolbar__nav', '›');
    nextBtn.type = 'button';
    nextBtn.setAttribute('aria-label', 'Next day');
    var todayBtn = el('button', 'btn log-toolbar__today', 'Today');
    todayBtn.type = 'button';
    toolbar.append(prevBtn, picker, nextBtn, todayBtn);

    var pager = el('div', 'log-pager');
    var strip = el('div', 'log-strip');
    strip.setAttribute('aria-label', 'Days. Swipe left or right to change day.');
    var panels = [el('section', 'log-day'), el('section', 'log-day'), el('section', 'log-day')];
    panels.forEach(function (p) { strip.appendChild(p); });
    pager.appendChild(strip);
    container.append(toolbar, pager);

    // ---- Data ----
    /** Reloads the live entries from the store. */
    function load() {
      return PlateStore.getAll('log_entries').then(function (list) { all = list.filter(function (e) { return !e.deleted; }); });
    }

    function saveEntry(entry) { return PlateStore.put('log_entries', entry).then(load).then(renderAll); }

    // ---- Drawing one day ----
    /** Builds one day panel: heading, the day's totals and the four meals. */
    function drawDay(panel, key) {
      panel.textContent = '';
      panel.setAttribute('data-day', key);
      var entries = C.entriesForDay(all, key);
      var label = C.dayLabel(key, today());
      var head = el('div', 'log-day__head');
      head.appendChild(el('h2', null, label));
      if (label !== key && /^(Today|Yesterday|Tomorrow)$/.test(label)) head.appendChild(el('span', 'muted', C.dayLabel(key, '')));
      panel.appendChild(head);

      // Summary area: the day's totals now; goal charts and reports can be added above or in it later
      var summary = el('div', 'log-summary');
      if (entries.length) {
        var view = PlateNutrientView.create(summary);
        view.setShowMissing(!!shell.settings.get('showMissing'));
        view.setValues({ title: 'Day total', subtitle: entries.length + (entries.length === 1 ? ' entry' : ' entries'), nutrients: C.totals(entries), compact: true });
      } else {
        summary.appendChild(el('p', 'muted log-empty', 'Nothing logged yet. Use Add on a meal to start.'));
      }
      panel.appendChild(summary);

      var groups = C.groupByMeal(entries);
      C.MEALS.forEach(function (m) {
        var card = el('section', 'card log-meal');
        var top = el('div', 'log-meal__head');
        top.appendChild(el('h3', null, m.label));
        var sum = groups[m.id].reduce(function (s, e) { return typeof e.nutrients.calories === 'number' ? s + e.nutrients.calories : s; }, 0);
        if (groups[m.id].length) top.appendChild(el('span', 'log-meal__kcal muted', kcalText(sum)));
        var add = el('button', 'btn log-add', 'Add');
        add.type = 'button';
        add.setAttribute('aria-label', 'Add to ' + m.label + ', ' + label);
        add.addEventListener('click', function () { shell.go('lookup', { mode: 'add', date: key, meal: m.id, autoScan: true }); });
        top.appendChild(add);
        card.appendChild(top);
        if (groups[m.id].length) {
          var list = el('ul', 'log-entries');
          groups[m.id].forEach(function (e) {
            var li = el('li');
            var btn = el('button', 'log-entry');
            btn.type = 'button';
            var text = el('span', 'log-entry__text');
            text.appendChild(el('span', 'log-entry__name', e.name));
            text.appendChild(el('span', 'log-entry__meta muted', e.portion));
            btn.append(text, el('span', 'log-entry__kcal', kcalText(e.nutrients.calories)));
            btn.addEventListener('click', function () { openEntry(e); });
            li.appendChild(btn);
            list.appendChild(li);
          });
          card.appendChild(list);
        }
        panel.appendChild(card);
      });
    }

    /** Redraws the three panels around the selected day, re-centers the strip and updates the toolbar. */
    function renderAll() {
      panelDays = [C.shiftDay(day, -1), day, C.shiftDay(day, 1)];
      panels.forEach(function (p, i) { drawDay(p, panelDays[i]); });
      picker.value = day;
      todayBtn.hidden = (day === today());
      settling = true;
      strip.scrollLeft = strip.clientWidth;               // the selected day is the middle panel
      window.setTimeout(function () { settling = false; }, 0);
      try { history.replaceState(null, '', '#/log/' + day); } catch (e) { /* the address just keeps its old day */ }
    }

    /** Selects a day and redraws. */
    function setDay(key) {
      if (!C.isDayKey(key)) return;
      day = key;
      renderAll();
    }

    /** After a swipe settles on the previous or next panel, that day becomes the selected one. */
    function onSettled() {
      if (settling || !strip.clientWidth) return;
      var index = Math.round(strip.scrollLeft / strip.clientWidth);
      if (index === 1) return;
      setDay(panelDays[index]);
    }
    strip.addEventListener('scroll', function () {
      if (settling) return;
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(onSettled, SETTLE_MS);
    });
    if ('onscrollend' in window) strip.addEventListener('scrollend', function () { window.clearTimeout(settleTimer); onSettled(); });

    function step(n) {
      if (!strip.clientWidth) { setDay(C.shiftDay(day, n)); return; }
      strip.scrollTo({ left: (n < 0 ? 0 : 2) * strip.clientWidth, behavior: 'smooth' });
    }
    prevBtn.addEventListener('click', function () { step(-1); });
    nextBtn.addEventListener('click', function () { step(1); });
    todayBtn.addEventListener('click', function () { setDay(today()); });
    picker.addEventListener('change', function () { if (C.isDayKey(picker.value)) setDay(picker.value); else picker.value = day; });
    document.addEventListener('keydown', function (e) {
      if (container.hidden || document.querySelector('dialog[open]')) return;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '')) return;
      if (e.key === 'ArrowLeft') step(-1); else if (e.key === 'ArrowRight') step(1);
    });
    window.addEventListener('resize', function () { if (!container.hidden) strip.scrollLeft = strip.clientWidth; });

    shell.settings.onChange(function (key) { if (key === 'showMissing' && !container.hidden) renderAll(); });
    shell.onDataChanged(function () { if (!container.hidden) load().then(renderAll); });

    // ---- Entry detail ----
    function openEntry(entry) {
      var where = C.mealLabel(entry.meal) + ', ' + C.dayLabel(entry.date, today());
      openSheet(entry.name, function (body, close) {
        body.appendChild(el('p', 'muted', entry.portion + ' · ' + (C.SOURCES[entry.source] || entry.source) + ' · ' + where));
        if (entry.estimate) body.appendChild(el('p', 'muted small', 'Estimate: this amount used an assumed density, so the numbers are approximate.'));
        var host = el('div');
        body.appendChild(host);
        var view = PlateNutrientView.create(host);
        view.setShowMissing(!!shell.settings.get('showMissing'));
        view.setValues({ title: kcalText(entry.nutrients.calories), subtitle: 'Saved for this entry only', nutrients: entry.nutrients });
        var row = el('div', 'log-sheet__actions');
        function action(label, fn, cls) {
          var b = el('button', 'btn' + (cls ? ' ' + cls : ''), label);
          b.type = 'button';
          b.addEventListener('click', fn);
          row.appendChild(b);
          return b;
        }
        action('Move', function () { close(); openMove(entry); });
        if (entry.source === 'manual') {
          action('Edit numbers', function () { close(); quickService({ entry: entry }).then(function (done) { if (done) load().then(renderAll); }); });
        } else {
          action('Change amount', function () {
            close();
            shell.go('lookup', { mode: 'replace', entryId: entry.id, createdAt: entry.created_at, date: entry.date, meal: entry.meal, name: entry.name, source: entry.source });
          });
        }
        if (entry.source !== 'manual') {
          action(entry.source === 'fatsecret' ? 'Search again' : 'Scan again', function () { close(); shell.go('lookup', { mode: 'again', query: entry.name, source: entry.source }); });
        }
        action('Delete', function () {
          SuiteDialog.confirm('"' + entry.name + '" is removed from ' + where + '.', {
            title: 'Delete this entry?', confirmLabel: 'Delete entry', danger: true, defaultCancel: true
          }).then(function (ok) {
            if (!ok) return;
            close();
            saveEntry(Object.assign({}, entry, { deleted: true, updated_at: PlateStore.nowIso() }));
          });
        }, 'btn--danger');
        action('Close', function () { close(); });
        body.appendChild(row);
      });
    }

    /** Moves an entry to another meal or day; no lookup is needed. */
    function openMove(entry) {
      openSheet('Move entry', function (body, close) {
        body.appendChild(el('p', 'muted', entry.name));
        var where = mealAndDay(entry.meal, entry.date, 'logMove');
        body.appendChild(where.node);
        var message = el('p', 'form-message form-message--error');
        message.hidden = true;
        var row = el('div', 'log-sheet__actions');
        var save = el('button', 'btn btn--primary', 'Move');
        save.type = 'button';
        var cancel = el('button', 'btn', 'Cancel');
        cancel.type = 'button';
        row.append(save, cancel);
        body.append(message, row);
        cancel.addEventListener('click', function () { close(); });
        save.addEventListener('click', function () {
          if (!C.isDayKey(where.getDay())) { message.textContent = 'Choose a valid day.'; message.hidden = false; return; }
          close();
          day = where.getDay();
          saveEntry(Object.assign({}, entry, { date: day, meal: where.getMeal(), updated_at: PlateStore.nowIso() }));
        });
      });
    }

    /** Shown every time the Log route opens: reload entries and select the day from the address (else the last day or today). */
    function onShow(context, info) {
      if (info.arg && C.isDayKey(info.arg)) day = info.arg;
      else if (!info.fromSettings) day = today();
      load().then(renderAll);
    }
    return { onShow: onShow };
  }

  PlateShell.register({
    id: 'log', label: 'Log', defaultOn: true,
    about: 'A daily food log with four meals, day totals and a swipeable calendar.',
    services: { 'log.add': addService, 'log.quick': quickService },
    render: render
  });
})();
