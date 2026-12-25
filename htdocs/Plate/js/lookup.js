// Plate Lookup module v1.0: one search box for barcodes and food or menu-item names, plus the camera scanner.
// A barcode (8 to 14 digits) goes to api/lookup.php (Open Food Facts and USDA); any other text goes to
// api/basic.php (plain USDA foods, shown first) and
// api/restaurant.php (fatsecret menu items, fuzzy matched). Every result is shown in the standard nutrient view
// (js/nutrient-view.js) with the portion converter. Registers itself with PlateShell as the "Lookup" module.
// Needs js/units.js, nutrients.js, food.js, nutrient-view.js, upc.js, scanner.js, api.js and shell.js.
// When the Log module is on, the top row holds the target day and meal (default: today and the meal for the time of day;
// the Log module can preset them), a shown item has an Add button inside the amount box that saves it straight to the log
// (service log.add, no dialog), and a "Quick add" button sits under the search box (service log.quick). The Log module can
// also open Lookup with a context: add to a day and meal (the camera starts), replace an entry (its name is searched), or
// just search a name again. With the Recipes module on, "My meals" (adds a saved meal's items to the target day and meal) and
// "My recipes" (shows a saved recipe as one food to log by servings) sit under Quick add, and the Recipes editor can open
// Lookup to add an ingredient (the Add button then reads "Add to recipe"). All API text is inserted with textContent, because Open Food Facts text is written by the public.

const LOOKUP_VERSION = '1.0';

(function () {
  'use strict';

  var SOURCE_LABELS = { off: 'Open Food Facts', usda: 'USDA' };

  /** Creates an element with optional class and text. */
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  /** Groups ranked restaurant items by restaurant, keeping the best-scoring restaurant first. */
  function groupByBrand(results) {
    var groups = [], index = {};
    results.forEach(function (item) {
      var name = item.brand_name || 'No brand (generic)';
      if (!(name in index)) { index[name] = groups.length; groups.push({ name: name, items: [] }); }
      groups[index[name]].items.push(item);
    });
    return groups;
  }

  /** Builds the Lookup screen inside its container. */
  function render(container, shell) {
    // ---- Layout ----
    var searchCard = el('section', 'card');
    var form = el('form');
    form.noValidate = true;
    var label = el('label', 'field-label', 'Barcode, product or menu item');
    label.setAttribute('for', 'lookupInput');
    var row = el('div', 'entry-row');
    var input = el('input', 'text-input text-input--words');
    input.id = 'lookupInput';
    input.type = 'text';
    input.autocomplete = 'off';
    input.autocapitalize = 'off';
    input.spellcheck = false;
    input.placeholder = 'e.g. 019022128593 or mcdonalds quarter pounder';
    input.maxLength = 80;
    var go = el('button', 'btn btn--primary', 'Search');
    go.type = 'submit';
    row.append(input, go);
    var message = el('p', 'form-message', '');
    message.setAttribute('role', 'alert');
    message.hidden = true;
    var choice = el('div', 'format-choice');
    choice.hidden = true;
    form.append(label, row, message, choice);

    var scanBtn = el('button', 'btn btn--scan', 'Scan barcode');
    scanBtn.type = 'button';
    var scanBox = el('div', 'scanner');
    scanBox.hidden = true;
    var finder = el('div', 'viewfinder');
    var video = el('video');
    video.setAttribute('playsinline', '');
    video.muted = true;
    video.autoplay = true;
    finder.append(video, el('div', 'reticle'));
    var scanStatus = el('p', 'muted scan-status');
    scanStatus.setAttribute('aria-live', 'polite');
    var scanRow = el('div', 'btn-row');
    var torchBtn = el('button', 'btn', 'Light on');
    torchBtn.type = 'button';
    torchBtn.hidden = true;
    var stopBtn = el('button', 'btn', 'Cancel');
    stopBtn.type = 'button';
    scanRow.append(torchBtn, stopBtn);
    scanBox.append(finder, scanStatus, scanRow);
    var scanMessage = el('p', 'form-message form-message--error');
    scanMessage.setAttribute('role', 'alert');
    scanMessage.hidden = true;
    var quickBtn = el('button', 'btn btn--block', 'Quick add (type the numbers yourself)');
    quickBtn.type = 'button';
    quickBtn.hidden = true;
    // Saved meals and recipes (shown only when the Recipes module is on and has some)
    var savedRow = el('div', 'btn-row');
    savedRow.hidden = true;
    var myMealsBtn = el('button', 'btn', 'My meals');
    myMealsBtn.type = 'button';
    var myRecipesBtn = el('button', 'btn', 'My recipes');
    myRecipesBtn.type = 'button';
    savedRow.append(myMealsBtn, myRecipesBtn);
    searchCard.append(form, scanBtn, scanBox, scanMessage, quickBtn, savedRow);

    // Target row: the day and meal an added item is logged under (shown when the Log module is on)
    var target = el('section', 'log-target');
    target.hidden = true;
    var targetRow = el('div', 'log-target__row');
    var targetDate = el('input', 'text-input');
    targetDate.type = 'date';
    targetDate.setAttribute('aria-label', 'Day to log under');
    var targetMeal = el('select', 'text-input');
    targetMeal.setAttribute('aria-label', 'Meal to log under');
    PlateLogCore.MEALS.forEach(function (m) {
      var o = el('option', null, m.label);
      o.value = m.id;
      targetMeal.appendChild(o);
    });
    targetRow.append(targetDate, targetMeal);
    // Shown while an existing entry is being changed
    var changeNote = el('div', 'log-target__note');
    changeNote.hidden = true;
    var changeText = el('p');
    var changeCancel = el('button', 'btn', 'Cancel');
    changeCancel.type = 'button';
    changeNote.append(changeText, changeCancel);
    target.append(targetRow, changeNote);

    var resultsBox = el('div', 'lookup-results');
    resultsBox.hidden = true;
    var detail = el('div', 'lookup-detail');
    detail.hidden = true;
    var backBtn = el('button', 'btn', '← Results');
    backBtn.type = 'button';
    backBtn.hidden = true;
    var sourceRow = el('div', 'nv-chips lookup-sources');
    sourceRow.setAttribute('role', 'group');
    sourceRow.setAttribute('aria-label', 'Data source');
    sourceRow.hidden = true;
    var viewHost = el('div');
    var actions = el('div', 'btn-row');
    detail.append(backBtn, sourceRow, viewHost, actions);
    container.append(target, searchCard, resultsBox, detail);

    var view = PlateNutrientView.create(viewHost);
    view.setShowMissing(shell.settings.get('showMissing'));
    shell.settings.onChange(function (key, value) { if (key === 'showMissing') view.setShowMissing(value); });

    // ---- Small helpers ----
    function showMessage(text, kind) {
      message.textContent = text || '';
      message.className = 'form-message' + (kind === 'error' ? ' form-message--error' : (kind === 'info' ? ' form-message--info' : ''));
      message.hidden = !text;
    }
    function showScanMessage(text) {
      scanMessage.textContent = text || '';
      scanMessage.hidden = !text;
    }
    function setBusy(busy) {
      go.disabled = busy;
      go.textContent = busy ? 'Searching…' : 'Search';
    }
    function clearOutput() {
      resultsBox.hidden = true;
      detail.hidden = true;
      choice.hidden = true;
    }

    // ---- Showing one item ----
    
    /** Shows a Food in the nutrient view; fromResults adds a button back to the list of menu items. */
    function showFood(food, fromResults) {
      view.setFood(food);
      actions.textContent = '';
      backBtn.hidden = !fromResults;
      detail.hidden = false;
      detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    // ---- Log hand-off ----
    var currentUpc = null;                // barcode of the item now shown (barcode sources only), kept on the saved entry
    var logContext = null;                // { mode: 'add' | 'replace' | 'recipe', date, meal, entryId, createdAt, name } from the Log or Recipes module
    var savedMeals = [], savedRecipes = [];   // the user's saved records, for the two buttons under Quick add
    var savedRequest = 0;                 // only the latest request is applied

    /** Saves the item and amount now shown under the target day and meal; the Log module opens on that day. */
    function addCurrentToLog() {
      var addToLog = shell.service('log.add');
      var cur = view.getCurrent();
      if (!addToLog || !cur) return;
      if (!cur.resolved.ok) { SuiteDialog.alert(cur.resolved.reason || 'Choose an amount first.', { title: 'Cannot add yet' }); return; }
      if (!PlateLogCore.isDayKey(targetDate.value)) { SuiteDialog.alert('Choose a valid day at the top of the screen.', { title: 'Cannot add yet' }); return; }
      addToLog({ food: cur.food, resolved: cur.resolved, date: targetDate.value, meal: targetMeal.value, context: logContext, upc: currentUpc }).then(function (done) {
        if (done) setLogContext(null);
      });
    }

    /** Hands the item and amount now shown to the recipe being built; the Recipes editor opens again with it added. */
    function addCurrentToRecipe() {
      var add = shell.service('recipes.addIngredient');
      var cur = view.getCurrent();
      if (!add || !cur) return;
      if (!cur.resolved.ok) { SuiteDialog.alert(cur.resolved.reason || 'Choose an amount first.', { title: 'Cannot add yet' }); return; }
      // An entry is built only to shape the item; its id, day and meal are not kept
      var built = PlateLogCore.buildEntry(cur.food, cur.resolved, { id: 'ingredient', now: PlateStore.nowIso(), date: PlateLogCore.dayKey(new Date()), meal: 'lunch', upc: currentUpc });
      if (!built.ok) { SuiteDialog.alert(built.error, { title: 'Cannot add yet' }); return; }
      add(PlateRecipeCore.itemFromEntry(built.entry)).then(function (done) { if (done) setLogContext(null); });
    }

    /** Shows what the item on screen would do to the goals on the target day (nothing while Goals or Log is off). */
    var impactRequest = 0;                 // only the latest request is applied
    function refreshImpact() {
      var request = ++impactRequest;
      var prepare = shell.service('goals.prepare');
      var day = targetDate.value;
      var forRecipe = !!logContext && logContext.mode === 'recipe';
      if (forRecipe || !prepare || !shell.service('log.add') || !PlateLogCore.isDayKey(day)) { view.setImpact(null); return; }
      var replaced = logContext && logContext.mode === 'replace' ? logContext.entryId : null;
      prepare().then(function (progress) {
        if (request === impactRequest) view.setImpact(function (nutrients) { return progress.impact(day, replaced, nutrients); });
      });
    }

    /** Sets the target row to a day and meal; with none given, to today and the meal that fits the time of day. */
    function setTarget(date, meal) {
      var now = new Date();
      targetDate.value = date || PlateLogCore.dayKey(now);
      targetMeal.value = meal || PlateLogCore.mealForHour(now.getHours());
    }

    /** Shows or hides the target row, the change note, Quick add, the saved-food buttons and the Add button to match the state. */
    function setLogContext(ctx) {
      logContext = ctx;
      var quick = shell.service('log.quick');
      var replacing = !!ctx && ctx.mode === 'replace';
      var forRecipe = !!ctx && ctx.mode === 'recipe' && !!shell.service('recipes.addIngredient');
      target.hidden = !(forRecipe || shell.service('log.add'));
      targetRow.hidden = forRecipe;                        // adding to a recipe has no day or meal
      changeNote.hidden = !(replacing || forRecipe);
      if (replacing) changeText.textContent = 'Changing: ' + ctx.name;
      if (forRecipe) changeText.textContent = 'Adding to recipe: ' + ctx.name;
      quickBtn.hidden = !quick || replacing || forRecipe;
      if (forRecipe) view.setAction('Add to recipe', addCurrentToRecipe);
      else view.setAction(shell.service('log.add') ? (replacing ? 'Save change' : 'Add') : null, addCurrentToLog);
      refreshSaved();
      refreshImpact();
    }

    /** Loads the saved meals and recipes and shows the buttons for the kinds that exist. */
    function refreshSaved() {
      var list = shell.service('recipes.list');
      var busy = !!logContext && (logContext.mode === 'replace' || logContext.mode === 'recipe');
      if (!list || busy || !shell.service('log.add')) { savedRow.hidden = true; return; }
      var request = ++savedRequest;
      list().then(function (records) {
        if (request !== savedRequest) return;
        savedMeals = PlateRecipeCore.listKind(records, 'meal');
        savedRecipes = PlateRecipeCore.listKind(records, 'recipe');
        myMealsBtn.hidden = !savedMeals.length || !shell.service('log.addMany');
        myRecipesBtn.hidden = !savedRecipes.length;
        savedRow.hidden = myMealsBtn.hidden && myRecipesBtn.hidden;
      });
    }

    /** Shows a saved recipe as one food (amount in servings) so it is added like any other item. */
    function showRecipe(record) {
      currentUpc = null;
      sourceRow.hidden = true;
      resultsBox.hidden = true;
      showMessage('');
      showFood(PlateRecipeCore.toFood(record), false);
    }

    /** Finds a saved recipe by name (for Change amount and Copy to on a logged recipe) and shows it. */
    function openRecipeByName(name) {
      var list = shell.service('recipes.list');
      if (!list) { showMessage('Turn on the Recipes module to use "' + name + '".', 'error'); return; }
      list().then(function (records) {
        var wanted = String(name || '').trim().toLowerCase();
        var found = PlateRecipeCore.listKind(records, 'recipe').filter(function (r) { return r.name.trim().toLowerCase() === wanted; })[0];
        if (found) showRecipe(found);
        else showMessage('The recipe "' + name + '" no longer exists, so there is nothing to look up. Delete the entry or edit its numbers by hand with Quick add.', 'error');
      });
    }

    /** The sheet that lists the saved recipes; choosing one shows it. */
    function pickRecipe() {
      PlateSheet.open('My recipes', function (body, close) {
        var list = el('ul', 'item-list');
        savedRecipes.forEach(function (r) {
          var li = el('li');
          var btn = el('button', 'item-btn');
          btn.type = 'button';
          btn.setAttribute('data-recipe', r.name);
          btn.appendChild(el('span', 'item-btn__name', r.name));
          var kcal = PlateRecipeCore.perServing(r).calories;
          btn.appendChild(el('span', 'item-btn__meta', (typeof kcal === 'number' ? Math.round(kcal) + ' kcal' : '– kcal') + ' per serving · makes ' + r.servings));
          btn.addEventListener('click', function () { close(); showRecipe(r); });
          li.appendChild(btn);
          list.appendChild(li);
        });
        var cancel = el('button', 'btn btn--block', 'Cancel');
        cancel.type = 'button';
        cancel.addEventListener('click', function () { close(); });
        body.append(list, cancel);
      });
    }

    /** The sheet that lists the saved meals; choosing one lists its items to tick, then adds them to the target day and meal. */
    function pickMeal() {
      PlateSheet.open('My meals', function (body, close) {
        function cancelButton() {
          var cancel = el('button', 'btn btn--block', 'Cancel');
          cancel.type = 'button';
          cancel.addEventListener('click', function () { close(); });
          return cancel;
        }
        function listStep() {
          var list = el('ul', 'item-list');
          savedMeals.forEach(function (m) {
            var li = el('li');
            var btn = el('button', 'item-btn');
            btn.type = 'button';
            btn.setAttribute('data-meal', m.name);
            btn.appendChild(el('span', 'item-btn__name', m.name));
            btn.appendChild(el('span', 'item-btn__meta', m.items.length + (m.items.length === 1 ? ' item' : ' items') + ' · ' + Math.round(PlateRecipeCore.totals(m.items).calories || 0) + ' kcal'));
            btn.addEventListener('click', function () { itemsStep(m); });
            li.appendChild(btn);
            list.appendChild(li);
          });
          body.append(list, cancelButton());
        }
        function itemsStep(meal) {
          body.textContent = '';
          body.appendChild(el('h2', 'log-sheet__title', meal.name));
          body.appendChild(el('p', 'muted', 'Adds to ' + PlateLogCore.dayLabel(targetDate.value, PlateLogCore.dayKey(new Date())) + ', ' + PlateLogCore.mealLabel(targetMeal.value) + '. Untick what you skipped.'));
          var ticks = [];
          meal.items.forEach(function (item, i) {
            var row = el('label', 'check-row');
            var box = el('input');
            box.type = 'checkbox';
            box.checked = true;
            box.addEventListener('change', update);
            ticks.push(box);
            var text = el('span', 'log-entry__text');
            text.append(el('span', 'log-entry__name', item.name), el('span', 'log-entry__meta muted', item.portion));
            row.append(box, text);
            body.appendChild(row);
          });
          var add = el('button', 'btn btn--primary btn--block');
          add.type = 'button';
          function picked() { var keep = []; ticks.forEach(function (t, i) { if (t.checked) keep.push(i); }); return keep; }
          function update() {
            var n = picked().length;
            add.textContent = n ? 'Add ' + n + (n === 1 ? ' item' : ' items') : 'Nothing ticked';
            add.disabled = !n;
          }
          update();
          add.addEventListener('click', function () {
            if (!PlateLogCore.isDayKey(targetDate.value)) { SuiteDialog.alert('Choose a valid day at the top of the screen.', { title: 'Cannot add yet' }); return; }
            var addMany = shell.service('log.addMany');
            if (!addMany) return;
            var entries = PlateRecipeCore.mealEntries(meal, picked(), { now: PlateStore.nowIso(), date: targetDate.value, meal: targetMeal.value, newId: PlateStore.uuid });
            add.disabled = true;
            addMany(entries).then(function (done) { if (done) close(); else update(); });
          });
          body.append(add, cancelButton());
        }
        listStep();
      });
    }
    myRecipesBtn.addEventListener('click', pickRecipe);
    myMealsBtn.addEventListener('click', pickMeal);

    targetDate.addEventListener('change', refreshImpact);
    shell.onDataChanged(function () { if (!container.hidden) { refreshImpact(); refreshSaved(); } });
    quickBtn.addEventListener('click', function () {
      var q = shell.service('log.quick');
      if (q) q({ context: { date: targetDate.value, meal: targetMeal.value } });
    });
    changeCancel.addEventListener('click', function () {
      var back = logContext;
      setLogContext(null);
      clearOutput();
      if (back && back.mode === 'recipe') {
        var cancelIngredient = shell.service('recipes.cancelIngredient');
        if (cancelIngredient) cancelIngredient();
        return;
      }
      if (back) shell.go('log', null, back.date);
    });

    /** Shows the lookup answer for a barcode: both sources when both found it, one at a time. */
    function showBarcodeResult(data, norm) {
      var foods = PlateFood.fromLookup(data, new Date().toISOString());
      var found = ['off', 'usda'].filter(function (k) { return foods[k]; });
      resultsBox.hidden = true;
      if (!found.length) {
        var why = ['off', 'usda'].map(function (k) {
          var s = data.sources[k];
          return SOURCE_LABELS[k] + ': ' + (s ? (s.message || s.status).toString().replace(/_/g, ' ') : 'no answer');
        });
        showMessage('Not found, or no nutrition data. ' + why.join('. ') + '.', 'error');
        return;
      }
      showMessage('');
      // Prefer the source that gives a serving; otherwise the first that found it
      var first = found.filter(function (k) { return foods[k].servings.length; })[0] || found[0];
      sourceRow.textContent = '';
      sourceRow.hidden = found.length < 2;
      found.forEach(function (k) {
        var b = el('button', 'nv-chip' + (k === first ? ' is-selected' : ''), SOURCE_LABELS[k]);
        b.type = 'button';
        b.addEventListener('click', function () {
          Array.prototype.forEach.call(sourceRow.children, function (c) { c.classList.remove('is-selected'); });
          b.classList.add('is-selected');
          showFood(foods[k], false);
        });
        sourceRow.appendChild(b);
      });
      showFood(foods[first], false);
      if (found.length > 1) {
        var note = el('p', 'muted small', 'Both sources found this item. Their numbers can differ; pick the one that matches your package.');
        actions.appendChild(note);
      }
    }

    // ---- Barcode lookup ----
    function lookupBarcode(norm) {
      clearOutput();
      currentUpc = norm.code;
      setBusy(true);
      showMessage('Looking up ' + norm.code + '…', 'info');
      PlateApi.lookup(norm.code, norm.format, {}).then(function (data) {
        showBarcodeResult(data, norm);
      }).catch(function (err) {
        showMessage(err && err.message ? err.message : 'The lookup failed.', 'error');
      }).then(function () { setBusy(false); });
    }

    /** Lets the user choose between barcode formats when the digits fit more than one. */
    function showChoice(candidates, onPick) {
      choice.textContent = '';
      candidates.forEach(function (c) {
        var b = el('button', 'btn', c.label || c.format);
        b.type = 'button';
        b.addEventListener('click', function () { choice.hidden = true; onPick(c.format); });
        choice.appendChild(b);
      });
      choice.hidden = false;
    }

    function startBarcode(digits, formatHint) {
      var norm = UPC.normalize(digits, formatHint);
      if (norm.ambiguous) {
        showMessage(norm.error, 'info');
        showChoice(norm.candidates, function (format) { startBarcode(digits, format); });
        return;
      }
      if (!norm.ok) { showMessage(norm.error, 'error'); return; }
      lookupBarcode(norm);
    }

    // ---- Menu-item search ----
    /** A heading and its list of choices; each choice is { name, meta, open }. */
    function resultGroup(title, choices) {
      var section = el('div', 'brand-group');
      section.appendChild(el('h3', 'brand-group__name', title));
      var list = el('ul', 'item-list');
      choices.forEach(function (choiceItem) {
        var li = el('li');
        var btn = el('button', 'item-btn');
        btn.type = 'button';
        btn.appendChild(el('span', 'item-btn__name', choiceItem.name));
        if (choiceItem.meta) btn.appendChild(el('span', 'item-btn__meta', choiceItem.meta));
        btn.addEventListener('click', choiceItem.open);
        li.appendChild(btn);
        list.appendChild(li);
      });
      section.appendChild(list);
      return section;
    }

    /** Lists the basic foods first, then the matching menu items by restaurant or brand. */
    function showTextResults(query, basics, menu, problem) {
      resultsBox.textContent = '';
      detail.hidden = true;
      var items = menu ? menu.results : [];
      var count = basics.length + items.length;
      resultsBox.appendChild(el('h2', null, count ? count + ' match' + (count === 1 ? '' : 'es') : 'No matches'));
      if (!count) {
        resultsBox.appendChild(el('p', 'muted', 'Nothing close to "' + query + '" came back. Try fewer words, or just the restaurant name.'));
      }
      if (basics.length) {
        var basicChoices = basics.map(function (f) {
          return { name: f.name, meta: f.kcal === null ? '' : Math.round(f.kcal) + ' kcal per 100 g', open: function () { openBasic(f); } };
        });
        // Six to start with; the rest on request, so brand items are not pushed far down
        var group = resultGroup('Basic foods', basicChoices.slice(0, 6));
        if (basicChoices.length > 6) {
          var more = el('button', 'btn btn--block', 'More basic foods');
          more.type = 'button';
          more.addEventListener('click', function () { group.replaceWith(resultGroup('Basic foods', basicChoices)); });
          group.appendChild(more);
        }
        resultsBox.appendChild(group);
      }
      groupByBrand(items).forEach(function (group) {
        resultsBox.appendChild(resultGroup(group.name, group.items.map(function (item) {
          var bits = [];
          if (item.serving) {
            if (item.serving.description) bits.push(item.serving.description);
            if (item.serving.calories !== null && item.serving.calories !== undefined) bits.push(item.serving.calories + ' kcal');
          } else if (item.description) {
            bits.push(item.description);
          }
          if (!item.exact) bits.push('partial match');
          return { name: item.food_name, meta: bits.join(' · '), open: function () { openMenuItem(item); } };
        })));
      });
      if (problem) resultsBox.appendChild(el('p', 'muted', problem));
      resultsBox.hidden = false;
      resultsBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    /** Loads one basic food and shows it. */
    function openBasic(item) {
      currentUpc = null;
      showMessage('Loading ' + item.name + '…', 'info');
      PlateApi.basicFood(item.id).then(function (data) {
        showMessage('');
        var food = PlateFood.fromBasic(data, new Date().toISOString());
        if (!food) { showMessage('USDA has no figures for this food.', 'error'); return; }
        sourceRow.hidden = true;
        resultsBox.hidden = true;
        showFood(food, true);
      }).catch(function (err) {
        showMessage(err && err.message ? err.message : 'The item could not be loaded.', 'error');
      });
    }

    function openMenuItem(item) {
      currentUpc = null;
      showMessage('Loading ' + item.food_name + '…', 'info');
      PlateApi.restaurantFood(item.food_id).then(function (data) {
        showMessage('');
        var food = PlateFood.fromFatsecret(data, new Date().toISOString());
        if (!food) { showMessage('fatsecret returned no servings for this item.', 'error'); return; }
        sourceRow.hidden = true;
        resultsBox.hidden = true;
        showFood(food, true);
      }).catch(function (err) {
        showMessage(err && err.message ? err.message : 'The item could not be loaded.', 'error');
      });
    }

    /** Searches both sources at once; either one failing still shows the other's matches. */
    function searchText(query) {
      clearOutput();
      setBusy(true);
      showMessage('Searching…', 'info');
      var failed = function (err) { return { error: err && err.message ? err.message : 'The search failed.' }; };
      Promise.all([
        PlateApi.basicSearch(query).catch(failed),
        PlateApi.restaurantSearch(query, {}).catch(failed)
      ]).then(function (answers) {
        var basic = answers[0], menu = answers[1];
        if (basic.error && menu.error) { showMessage(menu.error, 'error'); return; }
        showMessage('');
        showTextResults(query, basic.foods || [], menu.error ? null : menu, basic.error || menu.error || '');
      }).then(function () { setBusy(false); });
    }

    backBtn.addEventListener('click', function () {
      detail.hidden = true;
      resultsBox.hidden = false;
      resultsBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    // ---- Form ----
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      showMessage('');
      showScanMessage('');
      var text = input.value.trim();
      if (!text) { showMessage('Type a barcode number or a food name.', 'error'); return; }
      var digits = text.replace(/[\s-]+/g, '');
      if (/^\d+$/.test(digits)) startBarcode(digits, '');
      else searchText(text);
    });

    // ---- Camera scanning ----
    var scanner = null;
    function closeScannerUi() {
      scanBox.hidden = true;
      scanBtn.hidden = false;
      torchBtn.hidden = true;
      torchBtn.textContent = 'Light on';
      scanStatus.textContent = '';
    }
    function startScan() {
      if (!scanner) return;
      showScanMessage('');
      showMessage('');
      clearOutput();
      scanBtn.hidden = true;
      scanBox.hidden = false;
      scanBox.scrollIntoView({ block: 'center', behavior: 'smooth' });
      scanner.start().catch(function () { /* the scanner already reported the reason */ });
    }
    function onScanned(r) {
      closeScannerUi();
      input.value = r.raw;
      if (!r.norm.ok) { startBarcode(r.raw, r.format); return; }
      lookupBarcode(r.norm);
    }
    if (window.PlateScanner) {
      scanner = PlateScanner.createScanner(video, {
        onResult: onScanned,
        onStatus: function (text) { scanStatus.textContent = text; },
        onError: function (text) { closeScannerUi(); showScanMessage(text); },
        onStopped: function () { closeScannerUi(); },
        onTorch: function (available) { torchBtn.hidden = !available; }
      });
      var reason = PlateScanner.unsupportedReason();
      if (reason) { scanBtn.disabled = true; showScanMessage(reason); }
    } else {
      scanBtn.disabled = true;
      showScanMessage('The scanner did not load. Reload the page, or type the number.');
    }
    scanBtn.addEventListener('click', startScan);

    /** Called each time Lookup is shown. A context from the Log module sets the target day and meal (and starts the camera
     *  for an add, or searches the entry's name for a replace); a plain visit clears any earlier context. */
    function onShow(ctx, info) {
      if (!ctx && info.fromSettings) { setLogContext(logContext); return; }   // back from Settings: keep the screen and target, refresh the buttons
      // Items found by barcode (Open Food Facts, USDA) keep no id, so they are looked up again by scanning; a menu item
      // (fatsecret) is searched again by its name
      var scanAgain = !!ctx && !ctx.upc && (ctx.source === 'off' || ctx.source === 'usda');
      var byUpc = !!ctx && !!ctx.upc && (ctx.source === 'off' || ctx.source === 'usda');   // the saved barcode repeats the lookup
      setTarget(ctx && ctx.date, ctx && ctx.meal);      // no context: today and the meal for the time of day
      var isRecipe = !!ctx && ctx.source === 'recipe';   // a logged recipe is looked up again from the saved recipe, by name
      if (ctx && ctx.mode === 'again') {
        setLogContext(null);
        clearOutput();
        if (isRecipe) {
          input.value = '';
          openRecipeByName(ctx.query);
        } else if (byUpc) {
          input.value = ctx.upc;
          startBarcode(ctx.upc, '');
        } else if (scanAgain) {
          input.value = '';
          showMessage('Scan the product\'s barcode again to look it up.', 'info');
          startScan();
        } else {
          input.value = ctx.query || '';
          form.dispatchEvent(new Event('submit', { cancelable: true }));
        }
        return;
      }
      setLogContext(ctx || null);
      if (!ctx) return;
      clearOutput();
      showMessage('');
      if (ctx.mode === 'replace' && isRecipe) {
        input.value = '';
        openRecipeByName(ctx.name);
      } else if (ctx.mode === 'replace' && byUpc) {
        input.value = ctx.upc;
        startBarcode(ctx.upc, '');
      } else if (ctx.mode === 'replace' && scanAgain) {
        input.value = '';
        showMessage('Scan the product\'s barcode again to choose the new amount.', 'info');
        startScan();
      } else if (ctx.mode === 'replace') {
        input.value = ctx.name || '';
        form.dispatchEvent(new Event('submit', { cancelable: true }));
      } else if (ctx.autoScan) {
        input.value = '';
        startScan();
      }
    }
    stopBtn.addEventListener('click', function () { if (scanner) scanner.stop('cancelled'); closeScannerUi(); });
    torchBtn.addEventListener('click', function () {
      var turnOn = torchBtn.textContent === 'Light on';
      scanner.setTorch(turnOn).then(function (on) { torchBtn.textContent = on ? 'Light off' : 'Light on'; });
    });

    setTarget();
    setLogContext(null);
    return { onShow: onShow };
  }

  PlateShell.register({ id: 'lookup', label: 'Lookup', reachable: true, about: 'Find a food by barcode, camera scan or menu-item name.', render: render });
})();
