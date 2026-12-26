// Recipes cookbooks v1.6: the list of cookbooks, one cookbook, and the cookbook chips on a recipe.
// A cookbook holds recipe ids; a recipe can be in several. Deleted recipes are simply not shown. It reads in sections:
// by meal on its own, or the owner's sections, each with a title, text, a picture and recipes in a chosen order.
(function () {
  'use strict';
  const { el, button, photo, data, save, go } = RecipeApp;

  const live = () => data.cookbooks.filter(c => !c.deleted).sort((a, b) => a.name.localeCompare(b.name));
  const recipesIn = book => book.recipe_ids.map(id => RecipeApp.findRecipe(id)).filter(Boolean);
  // Recipes that none of this profile's cookbooks holds, A to Z
  const unfiled = () => {
    const filed = new Set(live().flatMap(book => book.recipe_ids));
    return RecipeCore.find(data.recipes, data.tags, { sort: 'title' }).filter(r => !filed.has(r.id));
  };
  const stamp = (book, fields) => Object.assign({}, book, fields, { updated_at: RecipeStore.now() });

  async function askName(title, value, confirmLabel) {
    return (await SuiteDialog.prompt('', { title, value, maxLength: 80, confirmLabel }) || '').trim();
  }

  async function create(recipeIds) {
    const name = await askName('New cookbook', '', 'Create cookbook');
    if (!name) return null;
    const now = RecipeStore.now();
    return save('cookbooks', { id: RecipeStore.uuid(), created_at: now, updated_at: now, deleted: false,
      name, description: '', recipe_ids: recipeIds || [] });
  }

  /** The "Cookbooks" card of a recipe: tap a name to put the recipe in or take it out. */
  function card(recipeId) {
    const box = el('section', { class: 'card' });
    function draw() {
      box.textContent = '';
      box.append(el('h3', { text: 'Cookbooks' }), el('div', { class: 'chips' },
        live().map(book => button(book.name, async () => {
          const inside = book.recipe_ids.includes(recipeId);
          await save('cookbooks', stamp(book, { recipe_ids: inside ? book.recipe_ids.filter(i => i !== recipeId) : book.recipe_ids.concat(recipeId) }));
          draw();
        }, 'chip', { 'aria-pressed': String(book.recipe_ids.includes(recipeId)) })),
        button('+ New', async () => { if (await create([recipeId])) draw(); }, 'chip chip--add', { 'aria-label': 'New cookbook' })));
    }
    draw();
    return box;
  }

  function renderBooks(view) {
    const books = live();
    view.append(
      el('h2', { text: 'Cookbooks' }),
      button('+ New cookbook', async () => { const book = await create(); if (book) go('#/book/' + book.id); }, 'btn--primary btn--wide'),
      el('div', { class: 'cards' },
        books.length ? books.map(book => {
          const inside = recipesIn(book);
          const icon = RecipeCore.bookIcon(book, inside);
          return el('a', { class: 'card recipe-card', href: '#/book/' + book.id },
            icon ? photo(icon, 'thumb', 'recipe-card__img')
              : el('div', { class: 'recipe-card__img recipe-card__img--none', 'aria-hidden': 'true', text: '📖' }),
            el('div', { class: 'recipe-card__body' }, el('h2', { text: book.name }),
              el('p', { class: 'muted', text: inside.length + (inside.length === 1 ? ' recipe' : ' recipes') })));
        }) : el('p', { class: 'empty', text: 'No cookbooks yet.' }),
        books.length ? noneCard() : ''),
      RecipeSocial.booksSection());
  }

  /** The last card of the list: the recipes that are in no cookbook. */
  function noneCard() {
    const count = unfiled().length;
    return el('a', { class: 'card recipe-card', href: '#/book/none' },
      el('div', { class: 'recipe-card__img recipe-card__img--none', 'aria-hidden': 'true', text: '🗂️' }),
      el('div', { class: 'recipe-card__body' }, el('h2', { text: 'None' }),
        el('p', { class: 'muted', text: count + (count === 1 ? ' recipe' : ' recipes') + ' not in a cookbook' })));
  }

  function renderUnfiled(view) {
    const recipes = unfiled();
    view.append(el('h2', { text: 'Not in a cookbook' }),
      ...(recipes.length ? recipes.map(r => recipeRow(r)) : [el('p', { class: 'empty', text: 'Every recipe is in a cookbook.' })]));
  }

  /** The cookbook's recipes arranged into sections. */
  function layout(book) {
    const items = recipesIn(book).map(r => ({ id: r.id, title: r.title, meal: RecipeCore.mealOf(r, data.tags), recipe: r }));
    return RecipeCore.sectionsFor(book.sections, items);
  }

  async function printBook(book) {
    const url = async id => {
      const stored = id ? await RecipeStore.get('photos', id) : null;
      return stored ? URL.createObjectURL((await RecipeSync.fullPhoto(id)) || stored.thumb) : '';
    };
    const sections = [];
    for (const s of layout(book)) {
      if (!s.items.length && !s.text && !s.photo_id) continue;
      const recipes = [];
      for (const { recipe } of s.items) recipes.push({ recipe, image: await url(recipe.photo_ids[0]) });
      sections.push({ title: s.title, text: s.text, image: await url(s.photo_id), recipes });
    }
    const front = book.cover ? { cover: book.cover, image: await url(book.cover.photo_id) } : null;
    await RecipePrint.cookbook(book.name, sections, data.settings.units, front);
  }

  const recipeRow = (recipe, tools) => el('div', { class: 'book-row' },
    el('a', { class: 'card recipe-card', href: '#/recipe/' + recipe.id },
      recipe.photo_ids.length ? photo(recipe.photo_ids[0], 'thumb', 'recipe-card__img') : el('div', { class: 'recipe-card__img recipe-card__img--none', 'aria-hidden': 'true', text: '🍲' }),
      el('div', { class: 'recipe-card__body' }, el('h2', { text: recipe.title }), RecipeApp.tagLabels(recipe))),
    tools || '');

  function renderBook(view, id) {
    if (id === 'none') { renderUnfiled(view); return; }
    let book = data.cookbooks.find(c => c.id === id && !c.deleted);
    if (!book) {
      view.append(el('p', { class: 'empty', text: 'This cookbook is not here.' }));
      return;
    }
    const body = el('div', {});
    let mode = 'view';                 // view | add | arrange
    const update = async fields => { book = await save('cookbooks', stamp(book, fields)); draw(); };

    /** The sections as they would be saved. Arranging an automatic cookbook starts from what is on screen. */
    function working() {
      return layout(book).map(s => ({ id: s.id || RecipeStore.uuid(), title: s.title, text: s.text, photo_id: s.photo_id,
        recipe_ids: s.items.map(i => i.id) }));
    }

    /** Applies a change to the sections and saves them. */
    const arrange = change => {
      const sections = working();
      change(sections);
      return update({ sections: sections.length ? sections : null });
    };
    const shift = (list, index, step) => list.splice(index + step, 0, list.splice(index, 1)[0]);
    const newSection = title => ({ id: RecipeStore.uuid(), title, text: '', photo_id: '', recipe_ids: [] });

    function sectionEditor(section, index, all) {
      const picker = el('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async () => {
        const file = picker.files[0];
        if (!file) return;
        let stored;
        try { stored = await RecipePhotos.add(file); } catch (e) {
          await SuiteDialog.alert('That picture could not be read.', { title: 'No picture added' });
          return;
        }
        if (section.photo_id) await RecipeStore.remove('photos', section.photo_id);
        arrange(list => { list[index].photo_id = stored.id; });
      } });
      const title = el('input', { 'aria-label': 'Section title', placeholder: 'Section title', maxlength: 100,
        onchange: e => arrange(list => { list[index].title = e.target.value.trim(); }) });
      title.value = section.title;
      const words = el('textarea', { 'aria-label': 'Section text', placeholder: 'Words for this section (optional)', rows: 3,
        onchange: e => arrange(list => { list[index].text = e.target.value.trim(); }) });
      words.value = section.text;

      return el('section', { class: 'card section-edit' },
        el('div', { class: 'section-edit__head' }, title,
          button('↑', () => arrange(list => shift(list, index, -1)), 'small', { 'aria-label': 'Move section up', disabled: index === 0 }),
          button('↓', () => arrange(list => shift(list, index, 1)), 'small', { 'aria-label': 'Move section down', disabled: index === all.length - 1 })),
        words,
        section.photo_id ? photo(section.photo_id, 'thumb', 'section-edit__img') : '',
        el('div', { class: 'toolbar' },
          button(section.photo_id ? 'Change picture' : 'Add picture', () => picker.click()),
          section.photo_id ? button('Remove picture', async () => {
            await RecipeStore.remove('photos', section.photo_id);
            arrange(list => { list[index].photo_id = ''; });
          }) : '',
          section.items.length > 1 ? button('Sort A to Z', () => arrange(list => {
            list[index].recipe_ids = section.items.slice().sort((a, b) => a.title.localeCompare(b.title)).map(i => i.id);
          })) : ''),
        picker,
        section.items.map((item, at) => {
          const moveTo = el('select', { 'aria-label': 'Section of ' + item.title, onchange: e => arrange(list => {
            list[index].recipe_ids = list[index].recipe_ids.filter(r => r !== item.id);
            list[Number(e.target.value)].recipe_ids.push(item.id);
          }) }, all.map((s, n) => el('option', { value: n, text: s.title || 'Section ' + (n + 1) })));
          moveTo.value = String(index);
          return el('div', { class: 'section-item' },
            el('span', { text: item.title }),
            button('↑', () => arrange(list => shift(list[index].recipe_ids, at, -1)), 'small', { 'aria-label': 'Move ' + item.title + ' up', disabled: at === 0 }),
            button('↓', () => arrange(list => shift(list[index].recipe_ids, at, 1)), 'small', { 'aria-label': 'Move ' + item.title + ' down', disabled: at === section.items.length - 1 }),
            all.length > 1 ? moveTo : '');
        }),
        button('Delete section', async () => {
          if (section.text || section.photo_id) {
            const ok = await SuiteDialog.confirm('Its text and picture go with it. The recipes move to the section next to it.',
              { title: 'Delete this section?', confirmLabel: 'Delete section', danger: true });
            if (!ok) return;
          }
          if (section.photo_id) await RecipeStore.remove('photos', section.photo_id);
          arrange(list => {
            const gone = list.splice(index, 1)[0];
            const next = list[Math.max(0, index - 1)];
            if (next) next.recipe_ids.push(...gone.recipe_ids);
          });
        }, 'small'));
    }

    // Stores a picture as the cookbook's own, or clears it when there is none
    async function setIcon(blob) {
      let id = '';
      if (blob) {
        try { id = (await RecipePhotos.add(blob)).id; } catch (e) {
          await SuiteDialog.alert('That picture could not be read.', { title: 'No picture added' });
          return;
        }
      }
      const old = book.icon_photo_id;
      await update({ icon_photo_id: id });
      if (old) await RecipeStore.remove('photos', old);
    }

    // Chooses the picture shown in the list of cookbooks; a cover page picture takes its place
    function iconCard(inside) {
      const box = el('section', { class: 'card' }, el('h3', { text: 'Picture in the cookbook list' }));
      const shown = RecipeCore.bookIcon(book, inside);
      if (shown) box.append(photo(shown, 'thumb', 'section-edit__img'));
      if (book.cover && book.cover.photo_id) {
        box.append(el('p', { class: 'muted', text: 'This is your cover page picture. Change it under Cover page.' }));
        return box;
      }
      const input = extra => el('input', Object.assign({ type: 'file', accept: 'image/*', hidden: true,
        onchange: e => { if (e.target.files[0]) setIcon(e.target.files[0]); } }, extra));
      const file = input({ id: 'bookIcon' }), camera = input({ capture: 'environment' });
      const withPhotos = inside.filter(r => r.photo_ids.length);
      const borrow = el('select', { 'aria-label': 'Use a picture from a recipe', onchange: async e => {
        const stored = await RecipeStore.get('photos', e.target.value);
        // The cookbook gets its own copy, so removing it never touches the recipe
        if (stored) setIcon((await RecipeSync.fullPhoto(stored.id)) || stored.thumb);
      } }, el('option', { value: '', text: 'Use a recipe’s picture…' }), withPhotos.map(r => el('option', { value: r.photo_ids[0], text: r.title })));
      if (!book.icon_photo_id) box.append(el('p', { class: 'muted', text: shown ? 'Taken from a recipe until you choose one.' : 'No picture yet.' }));
      box.append(el('div', { class: 'toolbar' },
        button('Take a photo', () => camera.click()),
        button('Choose a photo', () => file.click()),
        book.icon_photo_id ? button('Remove picture', () => setIcon(null)) : ''),
        withPhotos.length ? el('label', { class: 'field' }, borrow) : '', file, camera);
      return box;
    }

    function draw() {
      const inside = recipesIn(book);
      const sections = layout(book);
      body.textContent = '';
      body.append(el('h2', { text: book.name }),
        el('div', { class: 'toolbar' },
          button(mode === 'add' ? 'Done' : '+ Add recipes', () => { mode = mode === 'add' ? 'view' : 'add'; draw(); }, 'btn--primary'),
          button(mode === 'arrange' ? 'Done' : 'Edit sections', () => { mode = mode === 'arrange' ? 'view' : 'arrange'; draw(); }),
          mode === 'view' ? button('Cover page', () => go('#/cover/' + book.id)) : '',
          inside.length && mode === 'view' ? button('Print cookbook', () => printBook(book)) : ''));

      if (mode === 'add') {
        const all = RecipeCore.find(data.recipes, data.tags, { sort: 'title' });
        body.append(el('section', { class: 'card' }, all.length ? all.map(r => el('label', { class: 'check' },
          el('input', { type: 'checkbox', checked: book.recipe_ids.includes(r.id), onchange: e =>
            update({ recipe_ids: e.target.checked ? book.recipe_ids.concat(r.id) : book.recipe_ids.filter(i => i !== r.id) }) }),
          r.title)) : el('p', { class: 'muted', text: 'There are no recipes yet.' })));
      } else if (mode === 'arrange') {
        body.append(
          el('p', { class: 'muted', text: book.sections ? 'These are your own sections.' : 'Sorted by meal for now. Any change here makes these your own sections.' }),
          ...sections.map((s, i) => sectionEditor(s, i, sections)),
          el('div', { class: 'toolbar' },
            button('+ Add section', () => arrange(list => list.push(newSection('New section'))), 'btn--primary'),
            book.sections ? button('Sort by meal again', async () => {
              const ok = await SuiteDialog.confirm('Your sections, with their text and pictures, are removed. The recipes stay.',
                { title: 'Go back to sorting by meal?', confirmLabel: 'Sort by meal', danger: true });
              if (!ok) return;
              for (const s of book.sections) if (s.photo_id) await RecipeStore.remove('photos', s.photo_id);
              update({ sections: null });
            }) : ''));
      } else {
        if (!inside.length) body.append(el('p', { class: 'empty', text: 'No recipes in this cookbook yet.' }));
        sections.forEach(s => body.append(el('div', { class: 'book-section' },
          s.title ? el('h3', { text: s.title }) : '',
          s.photo_id ? photo(s.photo_id, 'full', 'cover') : '',
          s.text ? el('p', { class: 'pre', text: s.text }) : '',
          s.items.map(i => recipeRow(i.recipe)))));
        body.append(iconCard(inside), ...RecipeSocial.ownerCards(book).filter(Boolean));
      }

      body.append(el('div', { class: 'actions' },
        button('Rename', async () => { const name = await askName('Rename cookbook', book.name, 'Rename'); if (name) update({ name }); }),
        button('Delete', async () => {
          const ok = await SuiteDialog.confirm('The recipes in it stay.', { title: 'Delete the cookbook ' + book.name + '?', confirmLabel: 'Delete cookbook', danger: true });
          if (!ok) return;
          await save('cookbooks', stamp(book, { deleted: true }));
          go('#/books');
        }, 'btn--danger')));
    }

    view.append(body);
    draw();
  }

  RecipeApp.cookbookCard = card;
  RecipeApp.screens.books = { render: renderBooks };
  RecipeApp.screens.book = { render: renderBook };
})();
