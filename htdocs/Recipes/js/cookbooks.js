// Recipes cookbooks v1.1: the list of cookbooks, one cookbook, and the cookbook chips on a recipe.
// A cookbook holds recipe ids in order; a recipe can be in several. Deleted recipes are simply not shown.
(function () {
  'use strict';
  const { el, button, photo, data, save, go } = RecipeApp;

  const live = () => data.cookbooks.filter(c => !c.deleted).sort((a, b) => a.name.localeCompare(b.name));
  const recipesIn = book => book.recipe_ids.map(id => RecipeApp.findRecipe(id)).filter(Boolean);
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
          const cover = inside.find(r => r.photo_ids.length);
          return el('a', { class: 'card recipe-card', href: '#/book/' + book.id },
            cover ? photo(cover.photo_ids[0], 'thumb', 'recipe-card__img')
              : el('div', { class: 'recipe-card__img recipe-card__img--none', 'aria-hidden': 'true', text: '📖' }),
            el('div', { class: 'recipe-card__body' }, el('h2', { text: book.name }),
              el('p', { class: 'muted', text: inside.length + (inside.length === 1 ? ' recipe' : ' recipes') })));
        }) : el('p', { class: 'empty', text: 'No cookbooks yet.' })),
      RecipeSocial.booksSection());
  }

  function renderBook(view, id) {
    let book = data.cookbooks.find(c => c.id === id && !c.deleted);
    if (!book) {
      view.append(el('p', { class: 'empty', text: 'This cookbook is not here.' }));
      return;
    }
    const body = el('div', {});
    let mode = 'view';                 // view | add | reorder
    const update = async fields => { book = await save('cookbooks', stamp(book, fields)); draw(); };

    function draw() {
      const inside = recipesIn(book);
      const ids = inside.map(r => r.id);
      const move = (index, step) => {
        const order = ids.slice();
        order.splice(index + step, 0, order.splice(index, 1)[0]);
        update({ recipe_ids: order });
      };
      body.textContent = '';
      body.append(el('h2', { text: book.name }),
        el('div', { class: 'toolbar' },
          button(mode === 'add' ? 'Done' : '+ Add recipes', () => { mode = mode === 'add' ? 'view' : 'add'; draw(); }, 'btn--primary'),
          inside.length > 1 ? button(mode === 'reorder' ? 'Done' : 'Reorder', () => { mode = mode === 'reorder' ? 'view' : 'reorder'; draw(); }) : '',
          inside.length ? button('Print cookbook', () => RecipePrint.cookbook(book.name, inside)) : ''));

      if (mode === 'add') {
        const all = RecipeCore.find(data.recipes, data.tags, { sort: 'title' });
        body.append(el('section', { class: 'card' }, all.length ? all.map(r => el('label', { class: 'check' },
          el('input', { type: 'checkbox', checked: book.recipe_ids.includes(r.id), onchange: e =>
            update({ recipe_ids: e.target.checked ? book.recipe_ids.concat(r.id) : book.recipe_ids.filter(i => i !== r.id) }) }),
          r.title)) : el('p', { class: 'muted', text: 'There are no recipes yet.' })));
      } else {
        if (!inside.length) body.append(el('p', { class: 'empty', text: 'No recipes in this cookbook yet.' }));
        body.append(...inside.map((r, index) => el('div', { class: 'book-row' },
          el('a', { class: 'card recipe-card', href: '#/recipe/' + r.id },
            r.photo_ids.length ? photo(r.photo_ids[0], 'thumb', 'recipe-card__img') : el('div', { class: 'recipe-card__img recipe-card__img--none', 'aria-hidden': 'true', text: '🍲' }),
            el('div', { class: 'recipe-card__body' }, el('h2', { text: r.title }))),
          mode === 'reorder' ? el('div', { class: 'row-tools' },
            button('↑', () => move(index, -1), 'small', { 'aria-label': 'Move up', disabled: index === 0 }),
            button('↓', () => move(index, 1), 'small', { 'aria-label': 'Move down', disabled: index === inside.length - 1 })) : '')));
      }

      if (mode === 'view') body.append(...RecipeSocial.ownerCards(book).filter(Boolean));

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
