// Plate Log module v1.1: the daily food log.
// A day pager (swipe left or right, or use the arrows) shows one day at a time with all four meals and the day's totals in
// the standard nutrient display; a date picker jumps to any day and Today comes back. Each meal has an Add button that opens
// Lookup (camera scanner started) aimed at that day and meal; its three-dot menu has Copy to (the date and meal picker, then
// copies of the entries), Create meal and Delete all, and a closed Nutrients graph shows the meal's share of the day for each
// nutrient chosen on the Goals tab. Tapping a nutrient in the day totals or the graph lists the day's foods by that nutrient
// (where a high sodium figure came from). Above Breakfast a row of cups tracks water: tapping an empty cup fills up to it,
// tapping a full cup empties it and those after it (the number of cups is set on the Goals tab). Entries are one static point-in-time record each (see
// js/log-core.js): there are no source ids and nothing stored here is ever used as lookup data. Tapping an entry opens its
// detail with Move, Change amount (a new lookup that replaces it), Copy to (the same lookup repeated as a new entry) and Delete.
// The module offers services through the shell: log.add (saves a looked-up item straight to the log), log.addMany (saves several
// entries, used for a saved meal) and log.quick (the Quick add sheet). With the Recipes module on, the meal menu also offers
// Create meal (service recipes.saveMeal). The selected day is kept in the address as #/log/YYYY-MM-DD.
// Needs js/units.js, nutrients.js, food.js, nutrient-view.js, log-core.js, store.js and shell.js.
// All text is inserted with textContent.

const LOG_VERSION = '1.1';

(function () {
  'use strict';

  var C = PlateLogCore;
  var N = PlateNutrients;
  var QUICK_LABELS = C.QUICK_LABELS;
  var SETTLE_MS = 140;                  // scroll quiet time that counts as "the swipe finished" where scrollend is missing
  var CUP_PX = 28;                      // width of one water cup button (.water__cup in app.css)
  var MORE_PX = 18;                     // width of a water ellipsis (.water__more in app.css)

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

  /** Saves a looked-up item straight to the log, with no dialog. opts: { food, resolved, date, meal, context }; a context of
   *  mode "replace" keeps that entry's id and creation time. Opens the Log on the day and resolves true when saved. */
  function addService(opts) {
    var ctx = opts.context;
    var replacing = !!(ctx && ctx.mode === 'replace');
    var built = C.buildEntry(opts.food, opts.resolved, {
      id: replacing ? ctx.entryId : PlateStore.uuid(), createdAt: replacing ? ctx.createdAt : undefined,
      now: PlateStore.nowIso(), date: opts.date, meal: opts.meal, name: C.displayName(opts.food), upc: opts.upc
    });
    if (!built.ok) {
      SuiteDialog.alert(built.error, { title: 'Cannot add yet' });
      return Promise.resolve(false);
    }
    return saveAndShow(built.entry);
  }

  /** Saves several entries (a saved meal's items), then opens the Log on their day. Resolves true. */
  function addManyService(entries) {
    if (!entries || !entries.length) return Promise.resolve(false);
    return entries.reduce(function (p, e) { return p.then(function () { return PlateStore.put('log_entries', e); }); }, Promise.resolve())
      .then(function () {
        PlateShell.go('log', null, entries[0].date);
        return true;
      });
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
    return PlateSheet.open(existing ? 'Edit quick add' : 'Quick add', function (body, close) {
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
    var water = {};                     // day -> water record ({ id: day, cups, ... })
    var cupObservers = [];              // ResizeObservers of the drawn water rows
    var progress = null;                // goal answers from the goals.prepare service, null while Goals is off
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
      var prepare = shell.service('goals.prepare');
      return Promise.all([PlateStore.getAll('log_entries'), prepare ? prepare() : null, PlateStore.getAll('water')]).then(function (got) {
        all = got[0].filter(function (e) { return !e.deleted; });
        progress = got[1];
        water = {};
        got[2].forEach(function (w) { if (!w.deleted) water[w.id] = w; });
      });
    }

    function saveEntry(entry) { return PlateStore.put('log_entries', entry).then(load).then(renderAll); }

    // ---- Water ----
    /** The water card of one day: a row of cups, redrawn in place when tapped or when its width changes. */
    function waterCard(key, label) {
      var card = el('section', 'card water');
      var row = el('div', 'water__row');
      row.setAttribute('role', 'group');
      card.appendChild(row);
      var drawnStart = null;              // first cup drawn last time, to slide the row when it moves
      var drawnWidth = 0;

      function filledNow() { return water[key] ? water[key].cups : 0; }

      /** Draws the cups that fit; poured is the 0-based cup to start filling with an animation, if any. */
      function draw(poured) {
        var width = row.clientWidth;
        if (!width) return;
        drawnWidth = width;
        var goal = Number(shell.settings.get('waterCups')) || 10;
        var filled = Math.min(filledNow(), goal);
        var view = C.waterWindow(goal, filled, width, CUP_PX, MORE_PX);
        var focused = row.contains(document.activeElement) ? document.activeElement.getAttribute('data-cup') : null;
        row.textContent = '';
        row.setAttribute('aria-label', 'Water, ' + label + ': ' + filled + ' of ' + goal + ' cups');
        var strip = el('div', 'water__strip');
        if (drawnStart !== null && view.start !== drawnStart) strip.classList.add(view.start > drawnStart ? 'water__strip--forward' : 'water__strip--back');
        drawnStart = view.start;
        if (view.left) row.appendChild(el('span', 'water__more', '\u2026'));
        for (var i = view.start; i < view.start + view.count; i++) strip.appendChild(cupButton(i, filled, i === poured));
        row.appendChild(strip);
        if (view.right) row.appendChild(el('span', 'water__more', '\u2026'));
        if (focused !== null) {
          var again = row.querySelector('[data-cup="' + focused + '"]');
          if (again) again.focus({ preventScroll: true });
        }
      }

      /** One cup; the last full one carries its number. */
      function cupButton(i, filled, pour) {
        var full = i < filled;
        var b = el('button', 'water__cup' + (full ? ' is-full' : '') + (pour ? ' is-pouring' : ''));
        b.type = 'button';
        b.setAttribute('data-cup', i);
        b.setAttribute('aria-pressed', full ? 'true' : 'false');
        b.setAttribute('aria-label', 'Cup ' + (i + 1));
        var glass = el('span', 'water__glass');
        glass.appendChild(el('span', 'water__fill'));
        if (i === filled - 1) glass.appendChild(el('span', 'water__number', String(i + 1)));
        b.appendChild(glass);
        b.addEventListener('click', function () { setCups(full ? i : i + 1, full ? undefined : i); });
        return b;
      }

      function setCups(cups, poured) {
        var record = { id: key, updated_at: PlateStore.nowIso(), deleted: false, cups: cups };
        water[key] = record;
        draw(poured);
        PlateStore.put('water', record).catch(function () {
          SuiteDialog.alert('The water count could not be saved.', { title: 'Not saved' });
        });
      }

      // Draws once the row has a width, and again if that width changes (rotation, window resize)
      if (window.ResizeObserver) {
        var observer = new ResizeObserver(function () { if (row.clientWidth !== drawnWidth) draw(); });
        observer.observe(row);
        cupObservers.push(observer);
      } else {
        window.setTimeout(draw, 0);
      }
      return card;
    }

    // ---- Drawing one day ----
    /** Builds one day panel: heading, the day's totals and the four meals. */
    function drawDay(panel, key) {
      panel.textContent = '';
      panel.setAttribute('data-day', key);
      var entries = C.entriesForDay(all, key);
      var label = C.dayLabel(key, today());

      // Summary area: the day's totals now; goal charts and reports can be added above or in it later
      var summary = el('div', 'log-summary');
      var footnote = el('p', 'nv-footnote muted small', PlateNutrientView.footnote);   // bottom of the day; shown when a total has a *
      footnote.hidden = true;
      var goals = progress ? progress.forDay(key) : [];
      // Today shows its goals even before anything is logged, so the targets and catch-up figures are visible
      if (entries.length || (goals.length && key === today())) {
        var view = PlateNutrientView.create(summary);
        view.setShowMissing(!!shell.settings.get('showMissing'));
        view.setValues({
          nutrients: C.totals(entries), compact: true, hideHead: true, goals: goals, shown: shell.settings.get('shownNutrients'),
          missing: C.missingCounts(entries), onStars: function (any) { footnote.hidden = !any; },
          onPick: function (nutrient) { openFoods(nutrient, key); }
        });
      } else {
        summary.appendChild(el('p', 'muted log-empty', 'Nothing logged yet. Use + on a meal to start.'));
      }
      panel.appendChild(summary);
      panel.appendChild(waterCard(key, label));

      var groups = C.groupByMeal(entries);
      var dayTotals = C.totals(entries);
      var goalStatus = {};                // nutrient key -> goal status for this day, to colour a meal's bars
      goals.forEach(function (g) { goalStatus[g.nutrient] = g.status; });
      C.MEALS.forEach(function (m) {
        var card = el('section', 'card log-meal');
        var top = el('div', 'log-meal__head');
        top.appendChild(el('h3', null, m.label));
        var sum = groups[m.id].reduce(function (s, e) { return typeof e.nutrients.calories === 'number' ? s + e.nutrients.calories : s; }, 0);
        if (groups[m.id].length) top.appendChild(el('span', 'log-meal__kcal muted', kcalText(sum)));
        var add = el('button', 'btn log-add', '+');
        add.type = 'button';
        add.setAttribute('aria-label', 'Add to ' + m.label + ', ' + label);
        add.addEventListener('click', function () { shell.go('lookup', { mode: 'add', date: key, meal: m.id, autoScan: true }); });
        top.appendChild(add);
        if (groups[m.id].length) {
          var more = el('button', 'btn log-more', '\u22EE');
          more.type = 'button';
          more.setAttribute('aria-label', m.label + ' options');
          more.setAttribute('aria-haspopup', 'menu');
          more.setAttribute('aria-expanded', 'false');
          more.addEventListener('click', function () { toggleMenu(more, mealMenu(groups[m.id], m, key)); });
          top.appendChild(more);
        }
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
          card.appendChild(mealGraph(groups[m.id], dayTotals, goalStatus, key, m.id));
        }
        panel.appendChild(card);
      });
      panel.appendChild(footnote);
    }

    /** Redraws the three panels around the selected day, re-centers the strip and updates the toolbar. */
    function renderAll() {
      closeMenu();
      cupObservers.forEach(function (o) { o.disconnect(); });
      cupObservers = [];
      panelDays = [C.shiftDay(day, -1), day, C.shiftDay(day, 1)];
      panels.forEach(function (p, i) { drawDay(p, panelDays[i]); });
      picker.value = day;
      todayBtn.disabled = (day === today());              // always shown; greyed out on today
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

    shell.settings.onChange(function (key) { if ((key === 'showMissing' || key === 'shownNutrients' || key === 'waterCups') && !container.hidden) renderAll(); });
    shell.onDataChanged(function () { if (!container.hidden) load().then(renderAll); });

    // ---- Entry detail ----
    function openEntry(entry) {
      var where = C.mealLabel(entry.meal) + ', ' + C.dayLabel(entry.date, today());
      PlateSheet.open(entry.name, function (body, close) {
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
            shell.go('lookup', { mode: 'replace', entryId: entry.id, createdAt: entry.created_at, date: entry.date, meal: entry.meal, name: entry.name, source: entry.source, upc: entry.upc });
          });
        }
        if (entry.source !== 'manual') {
          action('Copy to…', function () { close(); shell.go('lookup', { mode: 'again', query: entry.name, source: entry.source, upc: entry.upc }); });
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

    // ---- Meal menu, graph and per-food breakdown ----
    var openGraphs = {};                // "day|meal" -> true while that meal's Nutrients graph is open
    var menu = null;                    // { node, anchor, off } while a meal menu is open

    /** Closes the open meal menu, if any. */
    function closeMenu() {
      if (!menu) return;
      menu.node.remove();
      menu.anchor.setAttribute('aria-expanded', 'false');
      document.removeEventListener('click', menu.off, true);
      document.removeEventListener('keydown', menu.off, true);
      menu = null;
    }

    /** Opens the menu under a three-dot button (or closes it when that button's menu is already open). items: [{ label, run, danger }]. */
    function toggleMenu(anchor, items) {
      var same = menu && menu.anchor === anchor;
      closeMenu();
      if (same) return;
      var node = el('div', 'log-menu');
      node.setAttribute('role', 'menu');
      items.forEach(function (item) {
        var b = el('button', 'log-menu__item' + (item.danger ? ' log-menu__item--danger' : ''), item.label);
        b.type = 'button';
        b.setAttribute('role', 'menuitem');
        b.addEventListener('click', function () { closeMenu(); item.run(); });
        node.appendChild(b);
      });
      anchor.parentNode.appendChild(node);
      anchor.setAttribute('aria-expanded', 'true');
      // A tap outside the menu, or Escape, closes it
      var off = function (e) {
        if (e.type === 'keydown') { if (e.key === 'Escape') closeMenu(); return; }
        if (!node.contains(e.target) && e.target !== anchor) closeMenu();
      };
      document.addEventListener('click', off, true);
      document.addEventListener('keydown', off, true);
      menu = { node: node, anchor: anchor, off: off };
    }

    /** The three-dot menu items for one meal. */
    function mealMenu(entries, m, dayKey) {
      var items = [{ label: 'Copy to…', run: function () { copyMeal(entries, m, dayKey); } }];
      var saveMeal = shell.service('recipes.saveMeal');
      if (saveMeal) items.push({ label: 'Create meal', run: function () { saveAsMeal(saveMeal, entries, m.id, dayKey); } });
      items.push({ label: 'Delete all', danger: true, run: function () { deleteMeal(entries, m, dayKey); } });
      return items;
    }

    /** A closed "Nutrients" block: for each nutrient ticked on the Goals tab, this meal's amount and its share of the day. */
    function mealGraph(mealEntries, dayTotals, goalStatus, dayKey, mealId) {
      var id = dayKey + '|' + mealId;
      var box = el('details', 'log-graph');
      box.open = !!openGraphs[id];
      box.addEventListener('toggle', function () { openGraphs[id] = box.open; });
      box.appendChild(el('summary', 'log-graph__title', 'Nutrients'));
      var totals = C.totals(mealEntries);
      var shown = shell.settings.get('shownNutrients') || N.DEFAULT_SHOWN;
      var drawn = 0;
      N.LIST.forEach(function (def) {
        var v = totals[def.key];
        if (shown.indexOf(def.key) < 0 || typeof v !== 'number') return;
        var dayValue = dayTotals[def.key];
        var share = (typeof dayValue === 'number' && dayValue > 0) ? Math.min(100, v / dayValue * 100) : 0;
        var row = PlateNutrientView.bar({
          tag: 'button', key: def.key, label: def.label, right: N.format(def.key, v) + ' ' + def.unit + ' · ' + Math.round(share) + '% of day',
          pct: share, tone: goalStatus[def.key] === 'over' ? 'over' : 'ok', title: def.label + ' in this meal, tap to see which foods'
        });
        row.setAttribute('aria-label', def.label + ' in this meal, tap to see which foods');
        row.addEventListener('click', function () { openFoods(def.key, dayKey); });
        box.appendChild(row);
        drawn++;
      });
      if (!drawn) box.appendChild(el('p', 'muted small', 'None of the chosen nutrients were provided for these foods.'));
      return box;
    }

    /** Lists the day's foods from the most to the least of one nutrient, with each one's share of the day's total. */
    function openFoods(nutrient, dayKey) {
      var def = N.get(nutrient);
      var entries = C.entriesForDay(all, dayKey);
      var total = C.totals(entries)[nutrient];
      var rows = entries.filter(function (e) { return typeof e.nutrients[nutrient] === 'number'; })
        .sort(function (a, b) { return b.nutrients[nutrient] - a.nutrients[nutrient]; });
      var goal = progress ? progress.forDay(dayKey).filter(function (g) { return g.nutrient === nutrient; })[0] : null;
      PlateSheet.open(def.label + ' by food', function (body, close) {
        body.appendChild(el('p', 'muted', C.dayLabel(dayKey, today()) + ': ' + (typeof total === 'number' ? N.format(nutrient, total) + ' ' + def.unit : 'not provided') + ' in all'));
        if (goal) body.appendChild(el('p', 'log-foods__goal log-foods__goal--' + goal.status, goal.valueText + '. ' + goal.note));
        if (!rows.length) {
          body.appendChild(el('p', 'muted', 'None of the foods logged this day gave a ' + def.label.toLowerCase() + ' amount.'));
        } else {
          var list = el('div', 'log-foods');
          rows.forEach(function (e) {
            var v = e.nutrients[nutrient];
            var share = total > 0 ? v / total * 100 : 0;
            var btn = PlateNutrientView.bar({
              tag: 'button', label: e.name, right: N.format(nutrient, v) + ' ' + def.unit + ' · ' + Math.round(share) + '%',
              pct: share, tone: 'ok', title: C.mealLabel(e.meal) + ' · ' + e.portion
            });
            btn.addEventListener('click', function () { close(); openEntry(e); });
            list.appendChild(btn);
          });
          body.appendChild(list);
        }
        var skipped = entries.length - rows.length;
        if (rows.length && skipped) body.appendChild(el('p', 'muted small', skipped + (skipped === 1 ? ' food' : ' foods') + ' did not give this amount and ' + (skipped === 1 ? 'is' : 'are') + ' not counted.'));
        var actions = el('div', 'log-sheet__actions');
        var done = el('button', 'btn', 'Close');
        done.type = 'button';
        done.addEventListener('click', function () { close(); });
        actions.appendChild(done);
        body.appendChild(actions);
      });
    }

    /** Copy to: the date and meal picker, then new entries (fresh ids) in the chosen meal; opens that day. */
    function copyMeal(entries, m, dayKey) {
      PlateSheet.open('Copy ' + m.label.toLowerCase() + ' to', function (body, close) {
        body.appendChild(el('p', 'muted', entries.length + (entries.length === 1 ? ' item' : ' items') + ' from ' + m.label + ', ' + C.dayLabel(dayKey, today())));
        var where = mealAndDay(m.id, dayKey, 'logCopy');
        body.appendChild(where.node);
        var message = el('p', 'form-message form-message--error');
        message.hidden = true;
        var row = el('div', 'log-sheet__actions');
        var save = el('button', 'btn btn--primary', 'Copy');
        save.type = 'button';
        var cancel = el('button', 'btn', 'Cancel');
        cancel.type = 'button';
        row.append(save, cancel);
        body.append(message, row);
        cancel.addEventListener('click', function () { close(); });
        save.addEventListener('click', function () {
          if (!C.isDayKey(where.getDay())) { message.textContent = 'Choose a valid day.'; message.hidden = false; return; }
          var base = Date.now();
          var copies = entries.map(function (e, i) {
            var stamp = new Date(base + i).toISOString();        // one millisecond apart keeps the order
            return Object.assign({}, e, { id: PlateStore.uuid(), date: where.getDay(), meal: where.getMeal(), created_at: stamp, updated_at: stamp, deleted: false });
          });
          save.disabled = true;
          close();
          addManyService(copies);
        });
      });
    }

    /** Removes every entry of a meal after a confirmation. */
    function deleteMeal(entries, m, dayKey) {
      var where = m.label + ', ' + C.dayLabel(dayKey, today());
      SuiteDialog.confirm(entries.length + (entries.length === 1 ? ' item is' : ' items are') + ' removed from ' + where + '.', {
        title: 'Delete all of ' + m.label.toLowerCase() + '?', confirmLabel: 'Delete all', danger: true, defaultCancel: true
      }).then(function (ok) {
        if (!ok) return;
        var now = PlateStore.nowIso();
        entries.reduce(function (p, e) {
          return p.then(function () { return PlateStore.put('log_entries', Object.assign({}, e, { deleted: true, updated_at: now })); });
        }, Promise.resolve()).then(load).then(renderAll);
      });
    }

    /** Asks for a name, then saves a logged meal's entries as a saved meal. */
    function saveAsMeal(saveMeal, entries, mealId, dayKey) {
      SuiteDialog.prompt('Name this meal. You can add all of it again with one tap from Lookup, under My meals.', {
        title: 'Save as meal', value: PlateRecipeCore.defaultMealName(mealId, dayKey), confirmLabel: 'Save meal'
      }).then(function (name) {
        if (name === null) return;
        saveMeal(entries, name).then(function (result) {
          if (result && result.ok) SuiteDialog.alert('"' + name.trim() + '" is saved. Add it from Lookup with My meals, or manage it on the Recipes tab.', { title: 'Meal saved' });
          else SuiteDialog.alert((result && result.error) || 'The meal could not be saved.', { title: 'Cannot save' });
        });
      });
    }

    /** Moves an entry to another meal or day; no lookup is needed. */
    function openMove(entry) {
      PlateSheet.open('Move entry', function (body, close) {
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
    services: { 'log.add': addService, 'log.addMany': addManyService, 'log.quick': quickService },
    render: render
  });
})();
