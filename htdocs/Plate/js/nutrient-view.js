// Plate nutrient view v0.8: the standard nutrient display with the portion converter.
// PlateNutrientView.create(container) returns { setFood(food), setValues(spec), getCurrent(), setShowMissing(bool) }.
//   - setFood shows a looked-up food with the portion converter; setValues shows fixed numbers with no amount box or
//     unit chips (a day's totals, a saved log entry); getCurrent reports the food, amount and unit the user chose
//   - compact setValues (day and week totals): the nutrients in shown[] are on the card and the rest are under
//     "See all nutrients"; a goal from goals[] is drawn into the calories figure, the macro tiles or its own row, in place
//     of the Daily Value
//   - a compact spec with onPick(nutrientKey) makes every nutrient row and tile tappable (the Log opens "which foods")
//   - setImpact shows what a looked-up food would do to the goals, recomputed as the amount changes
//   - header: name, brand, source (an Open Food Facts food also has a link to its page there, to correct it)
//   - portion converter: amount box plus unit chips (the source's servings, then g, oz, lb, ml, fl oz, cup, tbsp, tsp)
//   - key facts: calories, macro split bar, protein / carbs / fat, then sodium / sugars / fiber (shown[] when compact)
//   - collapsible sections (Fats, Carbs and sugars, Vitamins, Minerals) with % Daily Value bars
// Nutrients the source did not provide are hidden unless showMissing is on. All text is inserted with textContent.
// Needs js/units.js, js/nutrients.js and js/food.js. Open or closed sections and each item's last unit are remembered
// in localStorage (keys plateViewSections and plateLastUnit).
(function (root) {
  'use strict';

  var VIEW_VERSION = '0.8';
  var viewCount = 0;                                         // views created so far, for unique element ids

  var U = root.PlateUnits, N = root.PlateNutrients, F = root.PlateFood;
  var KEY_ROW = ['sodium', 'sugars', 'fiber'];                 // second line of key facts
  var KCAL_PER_G = { protein: 4, carbs_total: 4, fat: 9 };     // Atwater factors for the macro split

  /** Creates an element with optional class and text. */
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  /** Reads a JSON object from localStorage; storage problems give {}. */
  function readStore(key) {
    try {
      var v = JSON.parse(localStorage.getItem(key) || '{}');
      return (v && typeof v === 'object') ? v : {};
    } catch (e) { return {}; }
  }

  /** Saves a JSON object to localStorage, ignoring storage problems. */
  function writeStore(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage unavailable: the choice is just not remembered */ }
  }

  /** One nutrient row: label, value with unit, and a Daily Value bar when a Daily Value exists. Null when hidden. */
  function nutrientRow(def, value, showMissing) {
    var missing = (value === null || value === undefined);
    if (missing && !showMissing) return null;
    var row = el('div', 'nv-row' + (missing ? ' nv-row--missing' : ''));
    row.setAttribute('data-nutrient', def.key);
    row.appendChild(el('span', 'nv-row__label', def.label));
    row.appendChild(el('span', 'nv-row__value', missing ? 'not provided' : (N.format(def.key, value) + ' ' + def.unit)));
    var pct = missing ? null : N.percentDv(def.key, value);
    if (pct === null) row.appendChild(el('span', 'nv-row__pct'));        // empty cell keeps the value column aligned
    if (pct !== null) {
      row.appendChild(el('span', 'nv-row__pct', Math.round(pct) + '%'));
      var bar = el('span', 'nv-bar' + (pct > 100 ? ' nv-bar--over' : ''));
      bar.setAttribute('role', 'img');
      bar.setAttribute('aria-label', Math.round(pct) + ' percent of the daily value');
      var fill = el('span', 'nv-bar__fill');
      fill.style.setProperty('--w', Math.min(100, pct) + '%');
      bar.appendChild(fill);
      row.appendChild(bar);
    }
    return row;
  }

  /** Builds the macro split bar (share of calories from protein, carbs and fat), or null when a macro is missing. */
  function macroBar(values) {
    var parts = ['protein', 'carbs_total', 'fat'].map(function (k) {
      return { key: k, kcal: (typeof values[k] === 'number') ? values[k] * KCAL_PER_G[k] : null };
    });
    if (parts.some(function (p) { return p.kcal === null; })) return null;
    var total = parts.reduce(function (s, p) { return s + p.kcal; }, 0);
    if (total <= 0) return null;
    var wrap = el('div', 'nv-split');
    var bar = el('div', 'nv-split__bar');
    bar.setAttribute('role', 'img');
    var names = { protein: 'protein', carbs_total: 'carbs', fat: 'fat' };
    var summary = [];
    parts.forEach(function (p) {
      var share = p.kcal / total * 100;
      var seg = el('span', 'nv-split__seg nv-split__seg--' + p.key);
      seg.style.setProperty('--w', share + '%');
      bar.appendChild(seg);
      summary.push(Math.round(share) + '% ' + names[p.key]);
    });
    bar.setAttribute('aria-label', 'Calories from ' + summary.join(', '));
    wrap.appendChild(bar);
    wrap.appendChild(el('p', 'nv-split__text muted', summary.join(' · ') + ' of calories'));
    return wrap;
  }

  /** Adds a goal's bar (coloured by status), what is left or over, and the week's catch-up line when there is one. */
  function goalFoot(box, g, weekText) {
    if (g.percent !== null) {
      var bar = el('span', 'nv-bar nv-goal__bar');
      bar.setAttribute('role', 'img');
      bar.setAttribute('aria-label', Math.round(g.percent) + ' percent of the goal');
      var fill = el('span', 'nv-bar__fill');
      fill.style.setProperty('--w', Math.min(100, g.percent) + '%');
      bar.appendChild(fill);
      box.appendChild(bar);
    }
    box.appendChild(el('p', 'nv-goal__note', g.note));
    if (weekText) box.appendChild(el('p', 'nv-goal__week muted', weekText));
  }

  /** One goal as its own row: "total / target" and the goal bar. */
  function goalRow(g) {
    var row = el('div', 'nv-goal nv-goal--' + g.status);
    row.setAttribute('data-nutrient', g.nutrient);
    var top = el('div', 'nv-goal__top');
    top.appendChild(el('span', 'nv-goal__label', g.label));
    top.appendChild(el('span', 'nv-goal__value', g.valueText));
    row.appendChild(top);
    goalFoot(row, g, g.weekText);
    return row;
  }

  /** Creates the view inside a container element. */
  function create(container) {
    var food = null, qty = 1, unitId = null, showMissing = false;
    var fixed = null;                                        // { title, subtitle, nutrients, notes[] } in fixed-numbers mode
    var amountValid = true;                                  // false while the amount box holds something that is not a number
    var sections = readStore('plateViewSections');          // { sectionId: true when closed }
    var lastUnits = readStore('plateLastUnit');              // { "source:id": { qty, unit } }

    var root_ = el('div', 'nv');
    var head = el('section', 'card nv-head');
    var portion = el('section', 'card nv-portion');
    var facts = el('section', 'card nv-facts');
    var sectionBox = el('div', 'nv-sections');
    var foot = el('div', 'nv-foot');
    var impactBox = el('section', 'card nv-impact');
    impactBox.hidden = true;
    var impactFn = null;                                     // (nutrients) => rows, set through setImpact
    root_.append(head, portion, impactBox, facts, sectionBox, foot);

    /** Redraws the effect-on-goals card for the food and amount now shown. */
    function updateImpact() {
      impactBox.textContent = '';
      var r = (food && impactFn && amountValid) ? F.resolve(food, qty, unitId) : null;
      var rows = (r && r.ok) ? impactFn(r.nutrients) : [];
      impactBox.hidden = !rows.length;
      if (!rows.length) return;
      impactBox.appendChild(el('h3', 'nv-impact__title', 'Effect on your goals'));
      rows.forEach(function (x) {
        var row = el('div', 'nv-impact__row' + (x.tone ? ' nv-impact__row--' + x.tone : ''));
        row.appendChild(el('span', 'nv-impact__label', x.label));
        row.appendChild(el('span', 'nv-impact__text', x.text));
        impactBox.appendChild(row);
      });
    }
    container.appendChild(root_);

    // Portion controls that persist while numbers update, so the amount box keeps focus while typing
    var amountLabel = el('label', 'field-label', 'Amount');
    var amountId = 'nvAmount' + (++viewCount);                // unique per view, because several views can be on the page
    amountLabel.setAttribute('for', amountId);
    var amount = el('input', 'text-input nv-amount');
    amount.id = amountId;
    amount.type = 'text';
    amount.inputMode = 'decimal';
    amount.autocomplete = 'off';
    var chips = el('div', 'nv-chips');
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', 'Unit');
    var how = el('p', 'nv-how muted');
    how.setAttribute('aria-live', 'polite');
    var reason = el('p', 'nv-reason');
    reason.hidden = true;
    // The amount box and an optional action button (set by the host through setAction) share one row
    var amountRow = el('div', 'nv-amount-row');
    var actionBtn = el('button', 'btn btn--primary nv-add');
    actionBtn.type = 'button';
    actionBtn.hidden = true;
    var actionFn = null;
    actionBtn.addEventListener('click', function () { if (actionFn) actionFn(); });
    amountRow.append(amount, actionBtn);
    portion.append(amountLabel, amountRow, chips, how, reason);

    /** Shows the action button for a food and enables it only while the amount resolves to numbers. */
    function updateAction() {
      updateImpact();
      if (!actionFn || !food) { actionBtn.hidden = true; return; }
      actionBtn.hidden = false;
      var cur = amountValid ? F.resolve(food, qty, unitId) : null;
      actionBtn.disabled = !(cur && cur.ok);
    }

    /** Remembers the current amount and unit for this item. */
    function remember() {
      if (!food) return;
      lastUnits[food.source + ':' + food.sourceId] = { qty: qty, unit: unitId };
      writeStore('plateLastUnit', lastUnits);
    }

    /** Rebuilds the unit chips (their enabled state depends on the item, not on the amount). */
    function drawChips() {
      chips.textContent = '';
      if (!food) return;
      F.unitOptions(food).forEach(function (o) {
        var b = el('button', 'nv-chip' + (o.id === unitId ? ' is-selected' : '') + (o.enabled ? '' : ' is-unavailable'), o.label + (o.estimate ? ' ≈' : ''));
        b.type = 'button';
        b.setAttribute('aria-pressed', o.id === unitId ? 'true' : 'false');
        if (!o.enabled) b.setAttribute('aria-disabled', 'true');
        b.addEventListener('click', function () {
          if (!o.enabled) {                                  // an unavailable unit explains itself instead of doing nothing
            reason.textContent = o.label + ': ' + o.reason;
            reason.hidden = false;
            return;
          }
          reason.hidden = true;
          unitId = o.id;
          remember();
          drawChips();
          drawNumbers();
        });
        chips.appendChild(b);
      });
    }

    /** Adds a collapsible section; its open state is remembered. */
    function section(def, rows) {
      var d = el('details', 'card nv-section');
      d.open = !sections[def.id];
      var s = el('summary', 'nv-section__title', def.label);
      d.appendChild(s);
      var body = el('div', 'nv-section__body');
      rows.forEach(function (r) { body.appendChild(r); });
      d.appendChild(body);
      d.addEventListener('toggle', function () {
        sections[def.id] = !d.open;
        writeStore('plateViewSections', sections);
      });
      sectionBox.appendChild(d);
    }

    /** Recomputes everything that depends on the amount: key facts, sections, explanation. */
    function drawNumbers() {
      drawNumbersCore();
      updateAction();
    }
    function drawNumbersCore() {
      facts.textContent = '';
      sectionBox.textContent = '';
      how.textContent = '';
      how.classList.remove('nv-how--estimate');
      if (fixed) {
        drawValues(fixed.nutrients);
        return;
      }
      if (!food) return;
      var r = F.resolve(food, qty, unitId);
      if (!r.ok) {
        facts.appendChild(el('p', 'muted', r.reason));
        return;
      }
      how.textContent = r.how;
      if (r.estimate) how.classList.add('nv-how--estimate');
      drawValues(r.nutrients);
    }

    /** Draws key facts and the collapsible sections for a set of nutrient values ({ key: number | null }). */
    function drawValues(v) {
      var compact = !!(fixed && fixed.compact);
      var shown = compact ? (fixed.shown || N.DEFAULT_SHOWN) : null;
      var goals = (fixed && fixed.goals) || [];
      var goalFor = {};
      goals.forEach(function (g) { goalFor[g.nutrient] = g; });
      function isShown(k) { return !compact || shown.indexOf(k) >= 0; }
      function shownGoal(k) { return isShown(k) ? (goalFor[k] || null) : null; }
      /** A goal row where there is a goal, else the plain nutrient row (null when it has nothing to show). */
      function rowFor(def) { return goalFor[def.key] ? goalRow(goalFor[def.key]) : nutrientRow(def, v[def.key], showMissing); }

      // Key facts: calories, macro split, protein / carbs / fat
      var calGoal = shownGoal('calories');
      var cal = el('div', 'nv-cal');
      cal.appendChild(el('span', 'nv-cal__value', calGoal ? calGoal.totalText : (v.calories === null ? '–' : N.format('calories', v.calories))));
      cal.appendChild(el('span', 'nv-cal__unit', calGoal ? '/ ' + calGoal.targetText + ' calories' : 'calories'));
      if (!calGoal && v.calories === null) cal.appendChild(el('span', 'nv-cal__missing', 'not provided'));
      if (calGoal) {
        var calBox = el('div', 'nv-goal nv-goal--blend nv-goal--' + calGoal.status);
        calBox.setAttribute('data-nutrient', 'calories');
        calBox.appendChild(cal);
        goalFoot(calBox, calGoal, calGoal.weekText);
        facts.appendChild(calBox);
      } else {
        cal.setAttribute('data-nutrient', 'calories');
        facts.appendChild(cal);
      }
      var split = macroBar(v);
      if (split) facts.appendChild(split);
      var macros = el('div', 'nv-macros');
      ['protein', 'carbs_total', 'fat'].forEach(function (k) {
        var def = N.get(k);
        var g = shownGoal(k);
        var box = el('div', 'nv-macro nv-macro--' + k + (g ? ' nv-goal nv-goal--blend nv-goal--' + g.status : ''));
        var value = el('span', 'nv-macro__value', g ? g.totalText : (v[k] === null ? '–' : N.format(k, v[k]) + ' g'));
        box.setAttribute('data-nutrient', k);
        if (g) {
          value.appendChild(el('span', 'nv-macro__target', ' / ' + g.targetText + ' g'));
        }
        box.appendChild(value);
        box.appendChild(el('span', 'nv-macro__label', def.label.replace('Total ', '')));
        if (g) {
          goalFoot(box, g, g.shortWeekText);
        } else {
          var pct = (v[k] === null || compact) ? null : N.percentDv(k, v[k]);
          if (pct !== null) box.appendChild(el('span', 'nv-macro__pct', Math.round(pct) + '% DV'));
        }
        macros.appendChild(box);
      });
      facts.appendChild(macros);

      // Then one row each: the other shown nutrients when compact, else sodium / sugars / fiber
      var keys = compact
        ? N.LIST.map(function (n) { return n.key; }).filter(function (k) { return isShown(k) && ['calories', 'protein', 'carbs_total', 'fat'].indexOf(k) < 0; })
        : KEY_ROW;
      var keyRows = el('div', 'nv-keyrows');
      keys.forEach(function (k) {
        var row = rowFor(N.get(k));
        if (row) keyRows.appendChild(row);
      });
      if (keyRows.children.length) facts.appendChild(keyRows);

      // Collapsible sections; a section with nothing to show is left out. Compact leaves out what is already on the card.
      N.SECTIONS.forEach(function (def) {
        if (!def.collapsible) return;
        var rows = N.inSection(def.id).filter(function (n) { return !compact || !isShown(n.key); }).map(rowFor).filter(Boolean);
        if (rows.length) section(def, rows);
      });
      if (compact) foldSections(goals.filter(function (g) { return !isShown(g.nutrient); }), rowFor);
      if (compact && fixed.onPick) makePickable();
    }

    /** Makes each nutrient row and tile on the card a button that calls the spec's onPick with the nutrient key. */
    function makePickable() {
      var hint = el('p', 'nv-pick-hint muted small', 'Tap a nutrient to see which foods it came from.');
      facts.appendChild(hint);
      [facts, sectionBox].forEach(function (scope) {
        Array.prototype.forEach.call(scope.querySelectorAll('[data-nutrient]'), function (node) {
          if (node.parentNode.closest && node.parentNode.closest('[data-nutrient]')) return;   // the outer box already is the button
          var key = node.getAttribute('data-nutrient');
          node.classList.add('nv-pickable');
          node.setAttribute('role', 'button');
          node.tabIndex = 0;
          node.setAttribute('aria-label', N.get(key).label + ': which foods');
          node.addEventListener('click', function () { fixed.onPick(key); });
          node.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fixed.onPick(key); }
          });
        });
      });
    }

    /** Puts the sections, and hidden calorie or protein goals, into one "See all nutrients" block that starts closed. */
    function foldSections(hiddenGoals, rowFor) {
      var top = ['calories', 'protein'].filter(function (k) { return hiddenGoals.some(function (g) { return g.nutrient === k; }); })
        .map(function (k) { return rowFor(N.get(k)); });
      if (!top.length && !sectionBox.children.length) return;
      var over = hiddenGoals.filter(function (g) { return g.status === 'over'; }).length;
      var more = el('details', 'card nv-section nv-more');
      more.open = !!sections.more;
      more.appendChild(el('summary', 'nv-section__title', 'See all nutrients' + (over ? ' · ' + over + ' over' : '')));
      var body = el('div', 'nv-section__body');
      top.forEach(function (row) { body.appendChild(row); });
      while (sectionBox.firstChild) body.appendChild(sectionBox.firstChild);
      more.appendChild(body);
      more.addEventListener('toggle', function () {
        sections.more = more.open;
        writeStore('plateViewSections', sections);
      });
      sectionBox.appendChild(more);
    }

    /** Fills the header, footer notes and portion controls for the current food. */
    function drawFood() {
      head.textContent = '';
      foot.textContent = '';
      amount.value = '';
      amountValid = true;
      if (!food) { portion.hidden = true; return; }
      portion.hidden = false;
      if (food.brand) head.appendChild(el('p', 'muted brand-line', food.brand));
      head.appendChild(el('h2', 'product__name', food.name || 'Item'));
      head.appendChild(el('span', 'nv-source', food.attribution));
      var offUrl = F.offProductUrl(food);
      if (offUrl) {
        var fix = el('a', 'nv-fixlink', 'Wrong? Fix on Open Food Facts');
        fix.href = offUrl;
        fix.target = '_blank';
        fix.rel = 'noopener noreferrer';
        head.appendChild(fix);
      }

      var saved = lastUnits[food.source + ':' + food.sourceId];
      var start = (saved && F.resolve(food, saved.qty, saved.unit).ok) ? saved : F.defaultAmount(food);
      if (!start) {
        qty = 1; unitId = null;
        drawChips();
        facts.textContent = '';
        facts.appendChild(el('p', 'muted', 'This source gives no weight or volume for the item, so no amount can be chosen.'));
        updateAction();
        return;
      }
      qty = start.qty; unitId = start.unit;
      amount.value = U.formatNumber(qty);
      reason.hidden = true;
      drawChips();
      drawNumbers();

      food.notes.forEach(function (n) { foot.appendChild(el('p', 'muted small', n)); });
      if (food.other && food.other.length) {
        foot.appendChild(el('p', 'muted small', food.other.length + ' more nutrient' + (food.other.length === 1 ? '' : 's') + ' from the source are not shown here.'));
      }
    }

    amount.addEventListener('input', function () {
      var n = U.parseAmount(amount.value);
      if (n === null || n < 0) {                                 // not a number yet: say so instead of showing stale values
        amountValid = false;
        facts.textContent = '';
        sectionBox.textContent = '';
        how.textContent = '';
        facts.appendChild(el('p', 'muted', 'Enter an amount, for example 1 or 2.5.'));
        updateAction();
        return;
      }
      amountValid = true;
      qty = n;
      remember();
      drawNumbers();
    });

    return {
      /** Puts a button beside the amount box (label null removes it); fn runs when it is tapped. It is disabled while the amount gives no numbers. */
      setAction: function (label, fn) {
        actionFn = label ? fn : null;
        actionBtn.textContent = label || '';
        updateAction();
      },
      /** Sets the function that says what the shown amount does to the goals (null removes the card). */
      setImpact: function (fn) { impactFn = fn || null; updateImpact(); },
      /** Shows a Food (from PlateFood) or clears the view when given null. */
      setFood: function (f) { fixed = null; food = f; drawFood(); },
      /** Shows fixed numbers: spec is { title, subtitle, nutrients, notes[], compact, goals[], shown[] }; the amount box and unit chips are hidden, and compact puts everything outside shown[] into one closed block. */
      setValues: function (spec) {
        food = null;
        fixed = spec;
        head.hidden = false;
        head.textContent = '';
        foot.textContent = '';
        portion.hidden = true;
        head.hidden = !!spec.hideHead;                    // hideHead drops the title card so the numbers start at the top
        if (spec.subtitle) head.appendChild(el('p', 'muted brand-line', spec.subtitle));
        head.appendChild(el('h2', 'product__name', spec.title || 'Totals'));
        (spec.notes || []).forEach(function (n) { foot.appendChild(el('p', 'muted small', n)); });
        drawNumbers();
      },
      /** The food, amount and unit now shown and what they resolve to ({ ok, ... } from PlateFood.resolve), or null in fixed mode. */
      getCurrent: function () {
        if (!food) return null;
        return { food: food, qty: qty, unitId: unitId, resolved: amountValid ? F.resolve(food, qty, unitId) : { ok: false, reason: 'Enter an amount, for example 1 or 2.5.' } };
      },
      /** Turns the "not provided" rows on or off. */
      setShowMissing: function (on) { showMissing = !!on; drawNumbers(); },
      version: VIEW_VERSION
    };
  }

  root.PlateNutrientView = { create: create, version: VIEW_VERSION };
})(window);
