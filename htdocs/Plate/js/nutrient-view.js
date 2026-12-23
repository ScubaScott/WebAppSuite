// Plate nutrient view v1.1: the standard nutrient display with the portion converter.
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
//   - key facts: calories, macro split bar, then one bar row each for protein / carbs / fat / sodium / sugars / fiber (shown[] when compact)
//   - a week spec { days } (cumulative week) makes the target daily x 7 and draws a pace marker (goal.marker, or days / 7 for a
//     Daily Value target)
//   - every nutrient is one bar row: the name at the left, "value / target unit" at the right, a subdued fill behind the
//     text; the target is the goal when there is one, else the Daily Value (no Daily Value: value only, no fill)
//   - a compact spec's missing{} (counts of entries without a mandatory label nutrient) puts * after that nutrient's
//     value; the footnote "* indicates not all foods report values." goes under the numbers, or where the host puts it
//     when the spec has onStars(bool) (PlateNutrientView.footnote is the text)
//   - collapsible sections (Fats, Carbs and sugars, Vitamins, Minerals) of the same bar rows
// Nutrients the source did not provide are hidden unless showMissing is on. All text is inserted with textContent.
// Needs js/units.js, js/nutrients.js and js/food.js. Open or closed sections and each item's last unit are remembered
// in localStorage (keys plateViewSections and plateLastUnit).
(function (root) {
  'use strict';

  var VIEW_VERSION = '1.1';
  var viewCount = 0;                                         // views created so far, for unique element ids

  var U = root.PlateUnits, N = root.PlateNutrients, F = root.PlateFood;
  var KEY_ROW = ['protein', 'carbs_total', 'fat', 'sodium', 'sugars', 'fiber'];   // key fact rows of a single food
  var FOOTNOTE = '* indicates not all foods report values.';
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

  /** A number with thousands separators, as the goal figures are written. */
  function groupedNumber(key, value) {
    var text = N.format(key, value);
    return text === '' ? '' : Number(text).toLocaleString('en-US', { maximumFractionDigits: 2 });
  }

  /**
   * One nutrient as a bar row: the name inside at the left, "value* / target unit" inside at the right, and a subdued fill
   * behind the text for the share of the target. goal is a goals.js item or null (then the Daily Value is the target).
   * stars is true when some food did not report this nutrient. Null when the value is missing and showMissing is off.
   */
  function barRow(def, value, goal, stars, showMissing, week) {
    var missing = (value === null || value === undefined);
    if (missing && !showMissing && !goal) return null;
    // A week spec (days elapsed) makes the Daily Value a weekly target (x 7) with a marker at the pace so far
    var dv = (week && def.dv !== null) ? def.dv * 7 : def.dv;
    var pct = goal ? goal.percent : ((missing || dv === null) ? null : value / dv * 100);
    var marker = goal ? (goal.marker === undefined ? null : goal.marker) : ((week && pct !== null) ? week.days / 7 * 100 : null);
    var tone = goal ? (goal.status === 'over' ? 'over' : (goal.status === 'short' || goal.status === 'under' ? 'short' : 'ok'))
      : (pct !== null && pct > 100 ? 'dvover' : 'ok');
    var right;
    if (missing && !goal) {
      right = 'not provided';
    } else {
      var target = goal ? goal.targetText : (dv !== null ? groupedNumber(def.key, dv) : '');
      right = (goal ? goal.totalText : groupedNumber(def.key, value)) + (stars ? '*' : '') + (target ? ' / ' + target : '') + ' ' + def.unit;
    }
    return bar({ key: def.key, label: def.label, right: right, pct: pct, tone: tone, marker: marker, muted: missing && !goal });
  }

  /**
   * The shared bar row element: label inside at the left, right text inside at the right, a subdued fill of pct percent
   * behind them (none when pct is null). opts: { key (data-nutrient), label, right, pct, tone: ok|dvover|over|short,
   * muted, marker (percent of the bar for a pace line), tag ('div' or 'button'), title }. Also used by the Log's meal graph and "which foods" sheet.
   */
  function bar(opts) {
    var row = el(opts.tag || 'div', 'nv-bar-row nv-bar-row--' + (opts.tone || 'ok') + (opts.muted ? ' nv-bar-row--missing' : ''));
    if (row.tagName === 'BUTTON') row.type = 'button';
    if (opts.key) row.setAttribute('data-nutrient', opts.key);
    if (opts.title) row.title = opts.title;
    if (opts.pct !== null && opts.pct !== undefined) row.appendChild(el('span', 'nv-bar-row__fill')).style.setProperty('--w', Math.max(0, Math.min(100, opts.pct)) + '%');
    if (opts.marker !== null && opts.marker !== undefined) row.appendChild(el('span', 'nv-bar-row__mark')).style.setProperty('--m', Math.max(0, Math.min(100, opts.marker)) + '%');
    row.appendChild(el('span', 'nv-bar-row__label', opts.label));
    row.appendChild(el('span', 'nv-bar-row__value', opts.right));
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
      if (typeof g.marker === 'number') bar.appendChild(el('span', 'nv-bar__mark')).style.setProperty('--m', Math.min(100, g.marker) + '%');
      box.appendChild(bar);
    }
    box.appendChild(el('p', 'nv-goal__note', g.note));
    if (weekText) box.appendChild(el('p', 'nv-goal__week muted', weekText));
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
      Array.prototype.forEach.call(foot.querySelectorAll('.nv-footnote'), function (n) { n.remove(); });
      if (fixed && fixed.onStars) fixed.onStars(false);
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
      var counts = (fixed && fixed.missing) || {};
      var anyStar = false;
      /** True when some food did not report the nutrient (only mandatory label nutrients are ever counted). */
      function starred(k) { return N.isMandatory(k) && counts[k] > 0 && (v[k] !== null || !!goalFor[k]); }
      /** A bar row for the nutrient, drawn against its goal when it has one (null when it has nothing to show). */
      function rowFor(def) {
        var stars = starred(def.key);
        var row = barRow(def, v[def.key], goalFor[def.key] || null, stars, showMissing, fixed && fixed.week);
        if (row && stars) anyStar = true;
        return row;
      }

      // Key facts: calories, macro split, protein / carbs / fat
      var calGoal = shownGoal('calories');
      var cal = el('div', 'nv-cal');
      var calStar = starred('calories');
      if (calStar && (calGoal || v.calories !== null)) anyStar = true;
      cal.appendChild(el('span', 'nv-cal__value', (calGoal ? calGoal.totalText : (v.calories === null ? '–' : N.format('calories', v.calories))) + (calStar ? '*' : '')));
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
      // Then one row each: the other shown nutrients when compact, else sodium / sugars / fiber
      var keys = compact
        ? N.LIST.map(function (n) { return n.key; }).filter(function (k) { return isShown(k) && k !== 'calories'; })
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
      // The host places the footnote at the bottom of its page (spec.onStars); without one it sits under the numbers
      if (fixed && fixed.onStars) fixed.onStars(anyStar);
      else if (anyStar) foot.appendChild(el('p', 'nv-footnote muted small', FOOTNOTE));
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

  root.PlateNutrientView = { create: create, bar: bar, footnote: FOOTNOTE, version: VIEW_VERSION };
})(window);
