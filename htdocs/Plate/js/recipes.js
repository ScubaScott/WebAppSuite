// Plate Recipes module v0.1: the user's saved recipes and saved meals.
// A RECIPE is built here: a name, ingredients (each one looked up or scanned on the Lookup screen, or typed with Quick add)
// and how many servings it makes; it is logged as one food (see js/recipe-core.js). A saved MEAL is made from a logged meal
// (the Log's meal menu > Create meal) and is listed here to rename or delete; it is added from Lookup > My meals.
// The unsaved recipe is kept as a draft in localStorage (plateRecipeDraft) so it survives the trips to Lookup and back.
// Services offered through the shell: recipes.list (live records), recipes.saveMeal(entries, name), recipes.addIngredient(item)
// and recipes.cancelIngredient() (the last two are called by Lookup while it is adding to a recipe).
// Needs js/units.js, nutrients.js, food.js, nutrient-view.js, log-core.js, recipe-core.js, sheet.js, store.js and shell.js.
// All text is inserted with textContent.

const RECIPES_VERSION = '0.1';

(function () {
  'use strict';

  var C = PlateLogCore;
  var R = PlateRecipeCore;
  var N = PlateNutrients;
  var DRAFT_KEY = 'plateRecipeDraft';

  /** Creates an element with optional class and text. */
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function kcalText(value) { return (typeof value === 'number' ? Math.round(value).toLocaleString('en-US') : '–') + ' kcal'; }
  function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }

  /* ------------------------------------------------------------------ draft */

  /** The recipe being built: { id (null for a new one), createdAt, name, servings (typed text), items[], dirty }, or null. */
  function readDraft() {
    try {
      var d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
      return (d && typeof d === 'object' && Array.isArray(d.items)) ? d : null;
    } catch (e) { return null; }
  }
  function writeDraft(draft) {
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); } catch (e) { /* storage unavailable: the draft lasts until the page closes */ }
  }
  function clearDraft() {
    try { localStorage.removeItem(DRAFT_KEY); } catch (e) { /* nothing to clear */ }
  }

  /** The live saved meals and recipes. */
  function loadAll() {
    return PlateStore.getAll('recipes').then(function (list) { return list.filter(function (r) { return !r.deleted; }); });
  }

  /* --------------------------------------------------------------- services */

  /** Saves a logged meal's entries as a saved meal. Resolves { ok: true } or { ok: false, error }. */
  function saveMealService(entries, name) {
    var built = R.buildRecord({ kind: 'meal', name: name, items: entries }, { id: PlateStore.uuid(), now: PlateStore.nowIso() });
    if (!built.ok) return Promise.resolve(built);
    return PlateStore.put('recipes', built.record).then(function () { return { ok: true }; });
  }

  /** Adds an ingredient (an item built by Lookup) to the recipe draft and returns to the editor. */
  function addIngredientService(item) {
    var draft = readDraft();
    if (!draft) return Promise.resolve(false);
    if (draft.items.length >= R.ITEMS_MAX) {
      SuiteDialog.alert('A recipe can have up to ' + R.ITEMS_MAX + ' ingredients.', { title: 'Cannot add yet' });
      return Promise.resolve(false);
    }
    draft.items.push(item);
    draft.dirty = true;
    writeDraft(draft);
    PlateShell.go('recipes');
    return Promise.resolve(true);
  }

  function cancelIngredientService() { PlateShell.go('recipes'); }

  /* ------------------------------------------------------------------ module */

  function render(container, shell) {
    var listView = el('div');
    var editView = el('div');
    editView.hidden = true;
    container.append(listView, editView);

    /** Shows the list screen (redrawn from the store) and hides the editor. */
    function showList() {
      editView.hidden = true;
      listView.hidden = false;
      loadAll().then(drawList);
    }

    /* ------------------------------------------------------------------ list */

    function drawList(records) {
      listView.textContent = '';
      var recipes = R.listKind(records, 'recipe'), meals = R.listKind(records, 'meal');

      var recipeCard = el('section', 'card');
      recipeCard.appendChild(el('h2', null, 'My recipes'));
      if (!recipes.length) recipeCard.appendChild(el('p', 'muted', 'No recipes yet. A recipe is a set of ingredients saved as one food with a serving size, so you can log one serving at a time.'));
      recipes.forEach(function (r) {
        var b = el('button', 'goal-row');
        b.type = 'button';
        b.setAttribute('data-recipe', r.name);
        b.append(el('span', 'goal-row__name', r.name),
          el('span', 'goal-row__target muted', kcalText(R.perServing(r).calories) + ' · makes ' + plural(r.servings, 'serving')));
        b.addEventListener('click', function () { openEditor(r); });
        recipeCard.appendChild(b);
      });
      var create = el('button', 'btn btn--primary btn--block', 'New recipe');
      create.type = 'button';
      create.addEventListener('click', function () { openEditor(null); });
      recipeCard.appendChild(create);

      var mealCard = el('section', 'card');
      mealCard.appendChild(el('h2', null, 'Saved meals'));
      if (!meals.length) mealCard.appendChild(el('p', 'muted', 'No saved meals yet. On the Log, open the three-dot menu on a meal you have logged and choose Create meal, then add all of it again from Lookup with My meals.'));
      meals.forEach(function (m) {
        var b = el('button', 'goal-row');
        b.type = 'button';
        b.setAttribute('data-meal', m.name);
        b.append(el('span', 'goal-row__name', m.name), el('span', 'goal-row__target muted', plural(m.items.length, 'item') + ' · ' + kcalText(R.totals(m.items).calories)));
        b.addEventListener('click', function () { openMeal(m); });
        mealCard.appendChild(b);
      });
      listView.append(recipeCard, mealCard);
    }

    /** A saved meal: its items, with Rename and Delete. */
    function openMeal(meal) {
      PlateSheet.open(meal.name, function (body, close) {
        var list = el('ul', 'log-entries');
        meal.items.forEach(function (i) {
          var li = el('li', 'rec-item');
          var text = el('span', 'log-entry__text');
          text.append(el('span', 'log-entry__name', i.name), el('span', 'log-entry__meta muted', i.portion));
          li.append(text, el('span', 'log-entry__kcal', kcalText(i.nutrients.calories)));
          list.appendChild(li);
        });
        body.appendChild(list);
        var row = el('div', 'log-sheet__actions');
        function action(label, fn, cls) {
          var b = el('button', 'btn' + (cls ? ' ' + cls : ''), label);
          b.type = 'button';
          b.addEventListener('click', fn);
          row.appendChild(b);
        }
        action('Rename', function () {
          close();
          SuiteDialog.prompt('A new name for this meal.', { title: 'Rename meal', value: meal.name, confirmLabel: 'Rename' }).then(function (name) {
            if (name === null) return;
            var next = Object.assign({}, meal, { name: name.trim(), updated_at: PlateStore.nowIso() });
            var error = R.validate(next);
            if (error) { SuiteDialog.alert(error, { title: 'Cannot rename' }); return; }
            PlateStore.put('recipes', next).then(showList);
          });
        });
        action('Delete', function () {
          SuiteDialog.confirm('"' + meal.name + '" is removed from your saved meals. Days you already logged keep their entries.', {
            title: 'Delete this meal?', confirmLabel: 'Delete meal', danger: true, defaultCancel: true
          }).then(function (ok) {
            if (!ok) return;
            close();
            PlateStore.put('recipes', Object.assign({}, meal, { deleted: true, updated_at: PlateStore.nowIso() })).then(showList);
          });
        }, 'btn--danger');
        action('Close', function () { close(); });
        body.appendChild(row);
      });
    }

    /* ---------------------------------------------------------------- editor */

    var draft = null;

    /** Opens the editor on a saved recipe, a new one (null), or the draft in progress (resume). */
    function openEditor(record, resume) {
      if (resume) {
        draft = readDraft();
      } else if (record) {
        draft = { id: record.id, createdAt: record.created_at, name: record.name, servings: String(record.servings), items: record.items.slice(), dirty: false };
      } else {
        draft = { id: null, createdAt: null, name: '', servings: '1', items: [], dirty: false };
      }
      if (!draft) { showList(); return; }
      writeDraft(draft);
      listView.hidden = true;
      editView.hidden = false;
      buildEditor();
    }

    function buildEditor() {
      editView.textContent = '';
      var card = el('section', 'card');
      card.appendChild(el('h2', null, draft.id ? 'Edit recipe' : 'New recipe'));

      var nameLabel = el('label', 'field-label', 'Name');
      nameLabel.setAttribute('for', 'recipeName');
      var name = el('input', 'text-input rec-field');
      name.id = 'recipeName';
      name.type = 'text';
      name.autocomplete = 'off';
      name.maxLength = C.NAME_MAX;
      name.placeholder = 'e.g. Breakfast Burrito';
      name.value = draft.name;
      var servLabel = el('label', 'field-label', 'Makes (servings)');
      servLabel.setAttribute('for', 'recipeServings');
      var servings = el('input', 'text-input rec-field');
      servings.id = 'recipeServings';
      servings.type = 'text';
      servings.inputMode = 'decimal';
      servings.autocomplete = 'off';
      servings.value = draft.servings;
      card.append(nameLabel, name, servLabel, servings);

      var ingCard = el('section', 'card');
      ingCard.appendChild(el('h2', null, 'Ingredients'));
      var ingList = el('div', 'rec-items');
      var addRow = el('div', 'btn-row');
      var addBtn = el('button', 'btn btn--primary', 'Add ingredient');
      addBtn.type = 'button';
      var quickBtn = el('button', 'btn', 'Quick add ingredient');
      quickBtn.type = 'button';
      addRow.append(addBtn, quickBtn);
      ingCard.append(ingList, addRow);

      var numbers = el('section', 'rec-numbers');
      var message = el('p', 'form-message form-message--error');
      message.hidden = true;
      var actions = el('div', 'log-sheet__actions');
      var save = el('button', 'btn btn--primary', 'Save recipe');
      save.type = 'button';
      var cancel = el('button', 'btn', 'Cancel');
      cancel.type = 'button';
      actions.append(save, cancel);
      if (draft.id) {
        var del = el('button', 'btn btn--danger', 'Delete');
        del.type = 'button';
        actions.appendChild(del);
        del.addEventListener('click', function () {
          SuiteDialog.confirm('"' + draft.name + '" is removed from your recipes. Days you already logged keep their entries.', {
            title: 'Delete this recipe?', confirmLabel: 'Delete recipe', danger: true, defaultCancel: true
          }).then(function (ok) {
            if (!ok) return;
            var id = draft.id;
            PlateStore.getAll('recipes').then(function (all) {
              var rec = all.filter(function (r) { return r.id === id; })[0];
              return rec ? PlateStore.put('recipes', Object.assign({}, rec, { deleted: true, updated_at: PlateStore.nowIso() })) : null;
            }).then(function () { clearDraft(); draft = null; showList(); });
          });
        });
      }
      editView.append(card, ingCard, numbers, message, actions);

      /** The servings typed so far as a number, or null. */
      function servingsNumber() {
        var n = PlateUnits.parseAmount(servings.value);
        return (n !== null && n > 0) ? n : null;
      }

      /** Redraws the ingredient list. */
      function drawItems() {
        ingList.textContent = '';
        if (!draft.items.length) ingList.appendChild(el('p', 'muted', 'No ingredients yet. Scan or search each one and set its amount.'));
        draft.items.forEach(function (item, i) {
          var row = el('div', 'rec-item');
          var text = el('span', 'log-entry__text');
          text.append(el('span', 'log-entry__name', item.name), el('span', 'log-entry__meta muted', item.portion + ' · ' + kcalText(item.nutrients.calories)));
          var remove = el('button', 'btn rec-item__remove', '×');
          remove.type = 'button';
          remove.setAttribute('aria-label', 'Remove ' + item.name);
          remove.addEventListener('click', function () {
            draft.items.splice(i, 1);
            changed();
            drawItems();
          });
          row.append(text, remove);
          ingList.appendChild(row);
        });
        drawNumbers();
      }

      /** Redraws the per-serving numbers (needs ingredients and a servings number). */
      var view = null;
      function drawNumbers() {
        numbers.textContent = '';
        view = null;
        var n = servingsNumber();
        if (!draft.items.length) return;
        var head = el('div', 'summary-head');
        head.appendChild(el('h2', null, 'One serving'));
        numbers.appendChild(head);
        if (n === null) { numbers.appendChild(el('p', 'muted', 'Enter how many servings the recipe makes to see one serving.')); return; }
        var whole = R.totals(draft.items);
        view = PlateNutrientView.create(numbers);
        view.setShowMissing(!!shell.settings.get('showMissing'));
        view.setValues({
          nutrients: R.perServing({ items: draft.items, servings: n }), compact: true, hideHead: true, shown: shell.settings.get('shownNutrients'),
          notes: ['The whole recipe is ' + kcalText(whole.calories) + ' and makes ' + plural(n, 'serving') + '.']
        });
      }

      /** Copies the fields into the draft and keeps it in localStorage. */
      function syncFields() {
        draft.name = name.value;
        draft.servings = servings.value;
        writeDraft(draft);
      }
      /** A real edit: the fields are copied and the draft counts as having unsaved changes. */
      function changed() {
        draft.dirty = true;
        syncFields();
      }
      name.addEventListener('input', changed);
      servings.addEventListener('input', function () { changed(); drawNumbers(); });

      addBtn.addEventListener('click', function () {
        syncFields();
        shell.go('lookup', { mode: 'recipe', name: name.value.trim() || 'new recipe', autoScan: true });
      });
      quickBtn.addEventListener('click', function () {
        syncFields();
        quickIngredient().then(function (item) {
          if (!item) return;
          if (draft.items.length >= R.ITEMS_MAX) { SuiteDialog.alert('A recipe can have up to ' + R.ITEMS_MAX + ' ingredients.', { title: 'Cannot add yet' }); return; }
          draft.items.push(item);
          changed();
          drawItems();
        });
      });

      cancel.addEventListener('click', function () {
        function leave() { clearDraft(); draft = null; showList(); }
        if (!draft.dirty) { leave(); return; }
        SuiteDialog.confirm('Your changes to this recipe are not saved.', { title: 'Discard changes?', confirmLabel: 'Discard', cancelLabel: 'Keep editing', danger: true, defaultCancel: true })
          .then(function (ok) { if (ok) leave(); });
      });

      save.addEventListener('click', function () {
        syncFields();
        var built = R.buildRecord(
          { kind: 'recipe', name: name.value, items: draft.items, servings: servingsNumber() },
          { id: draft.id || PlateStore.uuid(), now: PlateStore.nowIso(), createdAt: draft.createdAt || undefined }
        );
        message.textContent = built.ok ? '' : built.error;
        message.hidden = built.ok;
        if (!built.ok) return;
        save.disabled = true;
        PlateStore.put('recipes', built.record).then(function () { clearDraft(); draft = null; showList(); });
      });

      drawItems();
    }

    /** The Quick add sheet for an ingredient: a name and typed nutrient numbers. Resolves the item, or null when cancelled. */
    function quickIngredient() {
      return PlateSheet.open('Quick add ingredient', function (body, close) {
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
        function setError(f, text) { f.error.textContent = text || ''; f.error.hidden = !text; }

        var name = field('Name', 'ingName', { maxLength: C.NAME_MAX, placeholder: 'e.g. Tortilla' });
        body.appendChild(name.wrap);
        var fields = {};
        var grid = el('div', 'log-quick-grid');
        C.QUICK_FIELDS.forEach(function (k) {
          fields[k] = field(C.QUICK_LABELS[k], 'ing_' + k, { inputMode: 'decimal' });
          grid.appendChild(fields[k].wrap);
        });
        var general = el('p', 'form-message form-message--error');
        general.hidden = true;
        body.append(grid, general);
        var row = el('div', 'log-sheet__actions');
        var add = el('button', 'btn btn--primary', 'Add');
        add.type = 'button';
        var cancel = el('button', 'btn', 'Cancel');
        cancel.type = 'button';
        row.append(add, cancel);
        body.appendChild(row);
        cancel.addEventListener('click', function () { close(null); });
        add.addEventListener('click', function () {
          var values = {};
          C.QUICK_FIELDS.forEach(function (k) { values[k] = fields[k].input.value; });
          // The entry is built only to check and shape the numbers; its id, day and meal are not kept
          var built = C.quickEntry({ name: name.input.value, values: values }, { id: 'ingredient', now: PlateStore.nowIso(), date: C.dayKey(new Date()), meal: 'lunch' });
          setError(name, built.ok ? '' : built.errors.name);
          C.QUICK_FIELDS.forEach(function (k) { setError(fields[k], built.ok ? '' : built.errors[k]); });
          var text = built.ok ? '' : (built.errors.values || built.errors.general || '');
          general.textContent = text;
          general.hidden = !text;
          if (built.ok) close(R.itemFromEntry(built.entry));
        });
      }).then(function (item) { return item || null; });
    }

    shell.onDataChanged(function () { if (!container.hidden && !listView.hidden) showList(); });

    /** Shown every time the Recipes route opens: back to the draft being built, else the list. */
    function onShow() {
      if (readDraft()) openEditor(null, true); else showList();
    }
    return { onShow: onShow };
  }

  PlateShell.register({
    id: 'recipes', label: 'Recipes', defaultOn: true,
    about: 'Saved recipes (ingredients with a serving size) and saved meals you can log in one tap.',
    services: {
      'recipes.list': loadAll, 'recipes.saveMeal': saveMealService,
      'recipes.addIngredient': addIngredientService, 'recipes.cancelIngredient': cancelIngredientService
    },
    render: render
  });
})();
