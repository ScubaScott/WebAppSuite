// Recipes editor v1.5: adds or changes a recipe. The work in progress is kept as a draft on the device, so it
// survives the page being reloaded (a phone may do that while the camera is open).
(function () {
  'use strict';
  const { el, button, photo, data, save, go } = RecipeApp;

  function readDraft() {
    try { return JSON.parse(localStorage.getItem(DRAFT_KEY)); } catch (e) { return null; }
  }

  function clearDraft() { localStorage.removeItem(DRAFT_KEY); }

  // An ingredient as the editor holds it: the amount as typed text, a unit id and one box for the name and note
  function newLine(type) {
    return { id: RecipeStore.uuid(), type: type || 'item', amountText: '', unit: '', name: '', scalable: true, original: '' };
  }

  function toLine(i) {
    return Object.assign(newLine(i.type), {
      id: i.id || RecipeStore.uuid(), amountText: RecipeScaler.editText(i.amount, i.amount_max),
      unit: i.unit || '', name: [i.item, i.note].filter(Boolean).join(', '), scalable: i.scalable !== false, original: i.original || '', food: i.food
    });
  }

  const isBlank = line => line.type === 'item' && !line.amountText.trim() && !line.name.trim();

  function toModel(recipe) {
    const model = JSON.parse(JSON.stringify(recipe));
    model.ingredients = recipe.ingredients.map(toLine);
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
    const review = restored ? draft.review : null;           // set when the draft came from an import
    const model = restored ? draft.model : toModel(existing || RecipeCore.emptyRecipe());
    let dirty = restored;
    // A draft saved by version 1.0 holds the name and note apart
    model.ingredients.forEach(line => {
      if (line.name !== undefined) return;
      line.name = [line.item, line.note].filter(Boolean).join(', ');
      line.unit = RecipeUnits.normalize(line.unit) || line.unit || '';
    });

    function changed() {
      dirty = true;
      try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ key, model, review })); } catch (e) { /* storage full: no draft */ }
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

    // One line per ingredient. A blank line always waits at the end; blank lines are dropped on save.
    const boxes = {};                 // the title, description and notes fields, by name

    // Puts the suggested spelling everywhere the word appears
    function respell(problem) {
      const whole = new RegExp('(^|[^A-Za-z’\'])' + problem.word + '(?![A-Za-z’\'])', 'g');
      const put = text => String(text).replace(whole, (all, lead) => lead + problem.suggest);
      ['title', 'description', 'notes'].forEach(name => {
        model[name] = put(model[name] || '');
        boxes[name].querySelector('input, textarea').value = model[name];
      });
      model.steps = model.steps.map(put);
      model.ingredients.forEach(line => { line.name = put(line.name); });
      drawSteps();
      drawIngredients();
    }

    // Spelling and other doubts from reading a photo, each dismissed or corrected with one tap
    const checkBox = el('div', {});
    function drawChecks() {
      checkBox.textContent = '';
      const drop = (list, item) => { list.splice(list.indexOf(item), 1); changed(); drawChecks(); };
      const words = review.words || [], notes = review.checks || [];
      const flagged = model.ingredients.filter(l => l.unsure).length;
      if (review.photo) {
        checkBox.append(el('p', { class: 'note' + (flagged + words.length + notes.length ? ' warn' : ''), text: flagged + words.length + notes.length
          ? 'Check these against the photo. ' + (flagged ? flagged + (flagged === 1 ? ' ingredient line is' : ' ingredient lines are') + ' highlighted below.' : '')
          : 'No problems were spotted. Still compare the amounts with the photo.' }));
      }
      if (words.length || notes.length) {
        checkBox.append(el('ul', { class: 'checks' },
          notes.map(note => el('li', {}, el('span', { text: note }), button('OK', () => drop(notes, note), 'small'))),
          words.map(p => el('li', {}, el('span', { text: p.message }),
            p.suggest ? button('Use “' + p.suggest + '”', () => { respell(p); drop(words, p); }, 'small btn--primary') : '',
            button('It’s right', () => drop(words, p), 'small')))));
      }
    }

    // What an import read, so it can be checked against the recipe below
    function reviewCard() {
      const unsure = !review.photo && model.ingredients.some(l => l.unsure);
      drawChecks();
      return el('section', { class: 'card card--review' }, el('h3', { text: 'Check the import' }),
        el('p', { class: 'muted', text: 'Nothing is saved until you tap Save.' + (unsure ? ' Highlighted lines may be wrong.' : '') }),
        review.note ? el('p', { class: 'note', text: review.note }) : '',
        review.duplicates.length ? el('p', { class: 'note warn', text: 'You may already have this recipe: ' + review.duplicates.join(', ') }) : '',
        checkBox,
        review.text ? el('details', {}, el('summary', { text: 'Original text' }), el('p', { class: 'pre', text: review.text })) : '');
    }

    const ingredientBox = el('div', {});
    let reordering = false;
    const reorderBtn = button('Reorder', () => { reordering = !reordering; drawIngredients(); });

    function needsBlank() {
      const last = model.ingredients[model.ingredients.length - 1];
      return !last || last.type === 'heading' || !isBlank(last);
    }

    function addBlank() {
      const line = newLine();
      model.ingredients.push(line);
      ingredientBox.append(ingredientRow(line));
    }

    function ingredientRow(line) {
      const update = (name, e) => {
        line[name] = e.target.value;
        delete line.unsure;
        delete line.why;
        row.classList.remove('ing-row--unsure');
        const why = row.querySelector('.ing-why');
        if (why) why.remove();
        e.target.removeAttribute('aria-invalid');
        changed();
        if (needsBlank()) addBlank();
      };
      const input = (name, label, cls, extra) => el('input', Object.assign(
        { class: cls, value: line[name], placeholder: label, 'aria-label': label, oninput: e => update(name, e) }, extra));
      const row = el('div', { class: 'ing-row' + (line.unsure ? ' ing-row--unsure' : '') });

      if (line.type === 'heading') {
        row.append(input('name', 'Section name (For the sauce)', 'ing-name ing-name--heading'));
      } else {
        const units = [''].concat(RecipeUnits.IDS);
        if (line.unit && !units.includes(line.unit)) units.push(line.unit);
        const unit = el('select', { class: 'ing-unit', 'aria-label': 'Measurement', onchange: e => update('unit', e) },
          units.map(u => el('option', { value: u, text: RecipeUnits.label(u) || '\u2013' })));
        unit.value = line.unit;
        row.append(
          input('amountText', 'Qty', 'ing-amount', { inputmode: 'decimal' }),
          unit,
          input('name', 'Ingredient', 'ing-name', { enterkeyhint: 'next', onkeydown: e => {
            if (e.key !== 'Enter' || !row.nextElementSibling) return;
            e.preventDefault();
            row.nextElementSibling.querySelector('input').focus();
          } }));
      }

      const move = step => {
        const from = model.ingredients.indexOf(line);
        model.ingredients.splice(from + step, 0, model.ingredients.splice(from, 1)[0]);
        changed();
        drawIngredients();
      };
      const index = model.ingredients.indexOf(line);
      if (reordering) {
        row.append(
          button('\u2191', () => move(-1), 'ing-btn', { 'aria-label': 'Move line up', disabled: index === 0 }),
          button('\u2193', () => move(1), 'ing-btn', { 'aria-label': 'Move line down', disabled: index === model.ingredients.length - 1 }));
      } else {
        row.append(button('\u2715', () => {
          model.ingredients.splice(model.ingredients.indexOf(line), 1);
          changed();
          drawIngredients();
        }, 'ing-btn', { 'aria-label': 'Remove line', tabindex: -1 }));
      }
      if (line.why) row.append(el('p', { class: 'ing-why', text: line.why.join(' ') }));
      return row;
    }

    function drawIngredients() {
      if (needsBlank()) model.ingredients.push(newLine());
      reorderBtn.textContent = reordering ? 'Done reordering' : 'Reorder';
      ingredientBox.textContent = '';
      model.ingredients.forEach(line => ingredientBox.append(ingredientRow(line)));
    }

    // A section heading takes the place of the waiting blank line, and a new blank line follows it
    function addSection() {
      const last = model.ingredients[model.ingredients.length - 1];
      if (last && isBlank(last)) model.ingredients.pop();
      const at = model.ingredients.push(newLine('heading')) - 1;
      changed();
      drawIngredients();
      ingredientBox.children[at].querySelector('input').focus();
    }

    // A textarea for pasting several lines at once
    function pasteBox(label, placeholder, apply) {
      const area = el('textarea', { rows: 6, placeholder, 'aria-label': label });
      const box = el('div', { class: 'paste', hidden: true }, area,
        button('Add these lines', () => { apply(area.value); area.value = ''; box.hidden = true; changed(); }, 'btn--primary'));
      return { box, toggle: button(label, () => { box.hidden = !box.hidden; if (!box.hidden) area.focus(); }) };
    }

    const pasteIngredients = pasteBox('Paste a list', 'One ingredient per line, for example:\n1 1/2 cups flour\n2-3 cloves garlic, minced', text => {
      model.ingredients = model.ingredients.filter(l => !isBlank(l)).concat(RecipeParser.parseList(text).map(toLine));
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
    const cameraInput = el('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true, onchange: addPhotos });
    const addPhotoBtn = button('+ Add photo', () => fileInput.click());
    const takePhotoBtn = button('Take a photo', () => cameraInput.click());

    async function addPhotos(event) {
      const input = event.target;
      const files = [...input.files];
      input.value = '';
      addPhotoBtn.disabled = takePhotoBtn.disabled = true;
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
      addPhotoBtn.disabled = takePhotoBtn.disabled = model.photo_ids.length >= RecipeCore.PHOTOS_MAX;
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
        if (isBlank(line)) continue;
        const heading = line.type === 'heading';
        const amount = RecipeParser.amount(heading ? '' : line.amountText);
        if (!amount) {
          ingredientBox.children[i].querySelector('.ing-amount').setAttribute('aria-invalid', 'true');
          await SuiteDialog.alert('"' + line.amountText + '" is not an amount. Use a number such as 2, 1.5 or 1/2.', { title: 'Check an amount' });
          return;
        }
        const named = heading ? { item: line.name, note: '' } : RecipeParser.splitName(line.name);
        lines.push(Object.assign({}, line, named, { amount: amount.amount, amount_max: amount.max, unit: line.unit }));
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
      review ? reviewCard() : '',
      restored && !review ? el('p', { class: 'note' }, 'Your unsaved changes were restored. ',
        button('Discard them', () => { clearDraft(); dirty = false; view.textContent = ''; render(view, id); }, 'small')) : '',
      el('section', { class: 'card' },
        boxes.title = field('Title', model.title, v => { model.title = v; }, { maxlength: RecipeCore.TITLE_MAX }),
        boxes.description = field('Description', model.description, v => { model.description = v; }, { rows: 2 }, 'textarea'),
        el('div', { class: 'field-row' },
          field('Makes', model.servings.amount, v => { model.servings.amount = v; }, { type: 'number', min: 0, step: 'any', inputmode: 'decimal' }),
          servingsLabel),
        el('div', { class: 'field-row' },
          ['prep_min:Prep (min)', 'cook_min:Cook (min)', 'total_min:Total (min)'].map(spec => {
            const [name, label] = spec.split(':');
            return field(label, model[name], v => { model[name] = v; }, { type: 'number', min: 0, inputmode: 'numeric' });
          }))),
      el('section', { class: 'card' }, el('h3', { text: 'Photos' }), photoBox, fileInput, cameraInput,
        el('div', { class: 'toolbar' }, takePhotoBtn, addPhotoBtn)),
      el('section', { class: 'card' }, el('h3', { text: 'Ingredients' }),
        ingredientBox,
        el('div', { class: 'toolbar' }, button('+ Section', addSection), pasteIngredients.toggle, reorderBtn),
        pasteIngredients.box),
      el('section', { class: 'card' }, el('h3', { text: 'Directions' }), stepBox,
        el('div', { class: 'toolbar' }, button('+ Step', () => { model.steps.push(''); changed(); drawSteps(); stepBox.lastElementChild.querySelector('textarea').focus(); }), pasteSteps.toggle),
        pasteSteps.box),
      el('section', { class: 'card' }, el('h3', { text: 'Tags' }), tagBox),
      el('section', { class: 'card' }, el('h3', { text: 'More' }),
        el('span', { class: 'muted', text: 'Rating' }), stars,
        el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: model.favorite,
          onchange: e => { model.favorite = e.target.checked; changed(); } }), 'Favorite'),
        boxes.notes = field('Notes', model.notes, v => { model.notes = v; }, { rows: 3 }, 'textarea'),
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

  RecipeApp.editorModel = toModel;
  RecipeApp.screens.new = { render: view => render(view, '') };
  RecipeApp.screens.edit = { render };
})();
