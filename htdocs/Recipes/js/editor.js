// Recipes editor v1.0: adds or changes a recipe. The work in progress is kept as a draft on the device, so it
// survives the page being reloaded (a phone may do that while the camera is open).
(function () {
  'use strict';
  const { el, button, photo, data, save, go } = RecipeApp;

  const UNIT_CHOICES = ['tsp', 'tbsp', 'cup', 'oz', 'lb', 'fl oz', 'qt', 'g', 'kg', 'ml', 'l',
    'pinch', 'clove', 'can', 'jar', 'package', 'slice', 'stick'];

  function readDraft() {
    try { return JSON.parse(localStorage.getItem(DRAFT_KEY)); } catch (e) { return null; }
  }

  function clearDraft() { localStorage.removeItem(DRAFT_KEY); }

  function newLine(type) {
    return { id: RecipeStore.uuid(), type: type || 'item', amountText: '', unit: '', item: '', note: '', scalable: true, original: '' };
  }

  // A parsed or saved ingredient as the editor holds it (amounts as typed text)
  function toLine(i) {
    return Object.assign(newLine(i.type), {
      id: i.id || RecipeStore.uuid(), amountText: RecipeScaler.editText(i.amount, i.amount_max),
      unit: RecipeUnits.label(i.unit), item: i.item, note: i.note, scalable: i.scalable !== false, original: i.original || ''
    });
  }

  function toModel(recipe) {
    const model = JSON.parse(JSON.stringify(recipe));
    model.ingredients = recipe.ingredients.map(toLine);
    if (!model.ingredients.length) model.ingredients.push(newLine());
    if (!model.steps.length) model.steps.push('');
    return model;
  }

  function render(view, id) {
    const existing = id ? RecipeApp.findRecipe(id) : null;
    if (id && !existing) {
      view.append(el('p', { class: 'empty', text: 'This recipe is not here.' }));
      return null;
    }
    const key = id || 'new';
    const draft = readDraft();
    const restored = !!(draft && draft.key === key);
    const model = restored ? draft.model : toModel(existing || RecipeCore.emptyRecipe());
    let dirty = restored;

    function changed() {
      dirty = true;
      try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ key, model })); } catch (e) { /* storage full: no draft */ }
    }

    function field(label, value, oninput, props, tag) {
      const input = el(tag || 'input', Object.assign({ oninput: e => { oninput(e.target.value); changed(); } }, props));
      input.value = value === null || value === undefined ? '' : value;
      return el('label', { class: 'field' }, el('span', { text: label }), input);
    }

    // Up, down and remove for one row of a list
    function rowTools(list, index, redraw, what) {
      const move = to => { list.splice(to, 0, list.splice(index, 1)[0]); changed(); redraw(); };
      return el('div', { class: 'row-tools' },
        button('↑', () => move(index - 1), 'small', { 'aria-label': 'Move ' + what + ' up', disabled: index === 0 }),
        button('↓', () => move(index + 1), 'small', { 'aria-label': 'Move ' + what + ' down', disabled: index === list.length - 1 }),
        button('✕', () => { list.splice(index, 1); changed(); redraw(); }, 'small', { 'aria-label': 'Remove ' + what }));
    }

    /* ---------------------------------------------------------- ingredients */

    const ingredientBox = el('div', {});

    function drawIngredients() {
      ingredientBox.textContent = '';
      model.ingredients.forEach((line, index) => {
        const input = (name, placeholder, cls, extra) => el('input', Object.assign({
          class: cls, value: line[name], placeholder, 'aria-label': placeholder,
          oninput: e => { line[name] = e.target.value; e.target.removeAttribute('aria-invalid'); changed(); }
        }, extra));
        const row = el('div', { class: 'ing-row' + (line.type === 'heading' ? ' ing-row--heading' : '') });
        if (line.type === 'heading') {
          row.append(input('item', 'Section name (For the sauce)', 'ing-item'));
        } else {
          row.append(
            input('amountText', 'Amount', 'ing-amount', { inputmode: 'text' }),
            input('unit', 'Unit', 'ing-unit', { list: 'unitList', autocapitalize: 'off' }),
            input('item', 'Ingredient', 'ing-item'),
            input('note', 'Note (chopped, softened)', 'ing-note'),
            el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: line.scalable,
              onchange: e => { line.scalable = e.target.checked; changed(); } }), 'Scale this amount'));
        }
        row.append(rowTools(model.ingredients, index, drawIngredients, 'line'));
        ingredientBox.append(row);
      });
    }

    function addLine(type) {
      model.ingredients.push(newLine(type));
      changed();
      drawIngredients();
      ingredientBox.lastElementChild.querySelector('input').focus();
    }

    // A textarea for pasting several lines at once
    function pasteBox(label, placeholder, apply) {
      const area = el('textarea', { rows: 6, placeholder, 'aria-label': label });
      const box = el('div', { class: 'paste', hidden: true }, area,
        button('Add these lines', () => { apply(area.value); area.value = ''; box.hidden = true; changed(); }, 'btn--primary'));
      return { box, toggle: button(label, () => { box.hidden = !box.hidden; if (!box.hidden) area.focus(); }) };
    }

    const pasteIngredients = pasteBox('Paste a list', 'One ingredient per line, for example:\n1 1/2 cups flour\n2-3 cloves garlic, minced', text => {
      model.ingredients = model.ingredients.filter(l => l.item || l.amountText).concat(RecipeParser.parseList(text).map(toLine));
      drawIngredients();
    });

    /* ---------------------------------------------------------------- steps */

    const stepBox = el('div', {});

    function drawSteps() {
      stepBox.textContent = '';
      model.steps.forEach((step, index) => {
        const area = el('textarea', { rows: 3, 'aria-label': 'Step ' + (index + 1), placeholder: 'Step ' + (index + 1),
          oninput: e => { model.steps[index] = e.target.value; changed(); } });
        area.value = step;
        stepBox.append(el('div', { class: 'step-row' }, area, rowTools(model.steps, index, drawSteps, 'step')));
      });
    }

    const pasteSteps = pasteBox('Paste steps', 'One step per line', text => {
      model.steps = model.steps.filter(s => s.trim()).concat(RecipeParser.parseSteps(text));
      drawSteps();
    });

    /* --------------------------------------------------------------- photos */

    const photoBox = el('div', { class: 'photo-grid' });
    const fileInput = el('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: addPhotos });
    const addPhotoBtn = button('+ Add photo', () => fileInput.click());

    async function addPhotos() {
      const files = [...fileInput.files];
      fileInput.value = '';
      addPhotoBtn.disabled = true;
      try {
        for (const file of files) {
          if (model.photo_ids.length >= RecipeCore.PHOTOS_MAX) {
            await SuiteDialog.alert('A recipe holds up to ' + RecipeCore.PHOTOS_MAX + ' photos.', { title: 'Photo limit' });
            break;
          }
          model.photo_ids.push((await RecipePhotos.add(file)).id);
          changed();
          drawPhotos();
        }
      } catch (err) {
        await SuiteDialog.alert('The photo could not be added. It may be a type this browser cannot open, or the device is out of space.', { title: 'Photo not added' });
      }
      drawPhotos();
    }

    function drawPhotos() {
      photoBox.textContent = '';
      model.photo_ids.forEach((pid, index) => {
        photoBox.append(el('figure', {}, photo(pid, 'thumb', 'photo-grid__img', 'Photo ' + (index + 1)),
          index === 0 ? el('figcaption', { text: 'Cover' })
            : button('Make cover', () => { model.photo_ids.unshift(model.photo_ids.splice(index, 1)[0]); changed(); drawPhotos(); }, 'small'),
          button('Remove', () => { model.photo_ids.splice(index, 1); changed(); drawPhotos(); }, 'small')));
      });
      addPhotoBtn.disabled = model.photo_ids.length >= RecipeCore.PHOTOS_MAX;
    }

    /* ------------------------------------------------------------ tags etc. */

    const tagBox = el('div', {});

    function drawTags() {
      tagBox.textContent = '';
      RecipeApp.liveGroups().forEach(group => {
        const tags = RecipeApp.liveTags(group.id);
        const toggle = tag => {
          const on = model.tag_ids.includes(tag.id);
          if (!group.multiple) model.tag_ids = model.tag_ids.filter(t => !tags.some(x => x.id === t));
          model.tag_ids = on ? model.tag_ids.filter(t => t !== tag.id) : model.tag_ids.concat(tag.id);
          changed();
          drawTags();
        };
        const add = async () => {
          const name = (await SuiteDialog.prompt('Name the new tag.', { title: 'New ' + group.name + ' tag', confirmLabel: 'Add tag' }) || '').trim().slice(0, 40);
          if (!name) return;
          let tag = tags.find(t => t.name.toLowerCase() === name.toLowerCase());
          if (!tag) {
            const now = RecipeStore.now();
            tag = await save('tags', { id: RecipeStore.uuid(), created_at: now, updated_at: now, deleted: false, group_id: group.id, name });
          }
          if (!model.tag_ids.includes(tag.id)) toggle(tag); else drawTags();
        };
        tagBox.append(el('div', {}, el('h4', { text: group.name }), el('div', { class: 'chips' },
          tags.map(t => button(t.name, () => toggle(t), 'chip', { 'aria-pressed': String(model.tag_ids.includes(t.id)) })),
          button('+ Add', add, 'chip chip--add', { 'aria-label': 'Add ' + group.name + ' tag' }))));
      });
    }

    const stars = el('div', { class: 'star-row', role: 'group', 'aria-label': 'Rating' });
    function drawStars() {
      stars.textContent = '';
      [1, 2, 3, 4, 5].forEach(n => stars.append(button(n <= model.rating ? '★' : '☆',
        () => { model.rating = model.rating === n ? 0 : n; changed(); drawStars(); }, 'star', { 'aria-label': n + ' stars' })));
    }

    /* ----------------------------------------------------------------- save */

    async function submit() {
      const lines = [];
      for (let i = 0; i < model.ingredients.length; i++) {
        const line = model.ingredients[i];
        const amount = RecipeParser.amount(line.type === 'heading' ? '' : line.amountText);
        if (!amount) {
          ingredientBox.children[i].querySelector('.ing-amount').setAttribute('aria-invalid', 'true');
          await SuiteDialog.alert('"' + line.amountText + '" is not an amount. Use numbers such as 2, 1 1/2 or 2-3, and put words in the note.', { title: 'Check an amount' });
          return;
        }
        lines.push(Object.assign({}, line, { amount: amount.amount, amount_max: amount.max,
          unit: RecipeUnits.normalize(line.unit) || line.unit.trim() }));
      }
      const built = RecipeCore.buildRecipe(Object.assign({}, model, { ingredients: lines }),
        { id: existing ? existing.id : RecipeStore.uuid(), now: RecipeStore.now(), createdAt: existing && existing.created_at });
      if (!built.ok) {
        await SuiteDialog.alert(built.error, { title: 'Not saved yet' });
        return;
      }
      const dropped = existing ? existing.photo_ids.filter(p => !built.record.photo_ids.includes(p)) : [];
      try {
        await save('recipes', built.record);
      } catch (err) {
        await SuiteDialog.alert('The recipe could not be saved. The device may be out of space. Your changes are still here.', { title: 'Not saved' });
        return;
      }
      for (const pid of dropped) await RecipeStore.remove('photos', pid);
      dirty = false;
      clearDraft();
      go('#/recipe/' + built.record.id);
    }

    drawIngredients();
    drawSteps();
    drawPhotos();
    drawTags();
    drawStars();

    const servingsLabel = field('Called', model.servings.label, v => { model.servings.label = v; }, { placeholder: 'servings', maxlength: 40 });

    view.append(
      el('h2', { text: existing ? 'Edit recipe' : 'New recipe' }),
      restored ? el('p', { class: 'note' }, 'Your unsaved changes were restored. ',
        button('Discard them', () => { clearDraft(); dirty = false; view.textContent = ''; render(view, id); }, 'small')) : '',
      el('section', { class: 'card' },
        field('Title', model.title, v => { model.title = v; }, { maxlength: RecipeCore.TITLE_MAX }),
        field('Description', model.description, v => { model.description = v; }, { rows: 2 }, 'textarea'),
        el('div', { class: 'field-row' },
          field('Makes', model.servings.amount, v => { model.servings.amount = v; }, { type: 'number', min: 0, step: 'any', inputmode: 'decimal' }),
          servingsLabel),
        el('div', { class: 'field-row' },
          ['prep_min:Prep (min)', 'cook_min:Cook (min)', 'total_min:Total (min)'].map(spec => {
            const [name, label] = spec.split(':');
            return field(label, model[name], v => { model[name] = v; }, { type: 'number', min: 0, inputmode: 'numeric' });
          }))),
      el('section', { class: 'card' }, el('h3', { text: 'Photos' }), photoBox, fileInput, addPhotoBtn),
      el('section', { class: 'card' }, el('h3', { text: 'Ingredients' }),
        el('datalist', { id: 'unitList' }, UNIT_CHOICES.map(u => el('option', { value: u }))),
        ingredientBox,
        el('div', { class: 'toolbar' }, button('+ Ingredient', () => addLine('item')), button('+ Section', () => addLine('heading')), pasteIngredients.toggle),
        pasteIngredients.box),
      el('section', { class: 'card' }, el('h3', { text: 'Directions' }), stepBox,
        el('div', { class: 'toolbar' }, button('+ Step', () => { model.steps.push(''); changed(); drawSteps(); stepBox.lastElementChild.querySelector('textarea').focus(); }), pasteSteps.toggle),
        pasteSteps.box),
      el('section', { class: 'card' }, el('h3', { text: 'Tags' }), tagBox),
      el('section', { class: 'card' }, el('h3', { text: 'More' }),
        el('span', { class: 'muted', text: 'Rating' }), stars,
        el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: model.favorite,
          onchange: e => { model.favorite = e.target.checked; changed(); } }), 'Favorite'),
        field('Notes', model.notes, v => { model.notes = v; }, { rows: 3 }, 'textarea'),
        field('Source name', model.source.name, v => { model.source.name = v; }, { placeholder: 'Grandma, a book, a website' }),
        field('Source link', model.source.url, v => { model.source.url = v; }, { type: 'url', inputmode: 'url' }),
        field('Nutrition', model.nutrition_text, v => { model.nutrition_text = v; }, { rows: 2 }, 'textarea')),
      el('div', { class: 'actions actions--sticky' },
        button('Save', submit, 'btn--primary'),
        button('Cancel', () => go(existing ? '#/recipe/' + existing.id : '#/'))));

    return {
      async canLeave() {
        if (!dirty) return true;
        const discard = await SuiteDialog.confirm('Your changes to this recipe are not saved.',
          { title: 'Discard changes?', confirmLabel: 'Discard changes', cancelLabel: 'Keep editing', danger: true });
        if (discard) clearDraft();
        return discard;
      }
    };
  }

  RecipeApp.screens.new = { render: view => render(view, '') };
  RecipeApp.screens.edit = { render };
})();
