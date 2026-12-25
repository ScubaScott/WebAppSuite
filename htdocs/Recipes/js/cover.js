// Recipes cookbook cover v1.0: arranging the page printed before the contents. The preview is the printed page itself
// (RecipePrint.coverPage), so things land where they are put. Drag them, or pick one and use the buttons.
(function () {
  'use strict';
  const { el, button, data, save, go } = RecipeApp;

  const NAMES = { photo: 'Picture', title: 'Title', text: 'Words' };
  const COLORS = [['white', 'White'], ['black', 'Black'], ['red', 'Red'], ['green', 'Green']];
  const limit = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function render(view, id) {
    let book = data.cookbooks.find(c => c.id === id && !c.deleted);
    if (!book) {
      view.append(el('p', { class: 'empty', text: 'This cookbook is not here.' }));
      return;
    }
    let chosen = 'title';
    let image = null;                  // the feathered picture, made once per stored photo
    let imageFor = '';
    const body = el('div', {});

    const store = async cover => {
      book = await save('cookbooks', Object.assign({}, book, { cover, updated_at: RecipeStore.now() }));
    };
    const change = async fields => { await store(Object.assign({}, book.cover, fields)); await draw(); };

    async function picture() {
      const photoId = book.cover.photo_id;
      if (photoId !== imageFor) {
        imageFor = photoId;
        const stored = photoId ? await RecipeStore.get('photos', photoId) : null;
        image = stored ? await RecipePrint.feathered(URL.createObjectURL((await RecipeSync.fullPhoto(photoId)) || stored.thumb)) : null;
      }
      return image;
    }

    /** Stores a picture for the cover and places it and the title to suit its shape. */
    async function setPicture(blob) {
      let stored;
      try { stored = await RecipePhotos.add(blob); } catch (e) {
        await SuiteDialog.alert('That picture could not be read.', { title: 'No picture added' });
        return;
      }
      const old = book.cover.photo_id;
      const size = await createImageBitmap(stored.full);
      const at = RecipeCore.coverLayout(size.height / size.width);
      await store(Object.assign({}, book.cover, { photo_id: stored.id, at: Object.assign({}, book.cover.at, { photo: at.photo, title: Object.assign({}, book.cover.at.title, { x: 50, y: at.title.y }) }) }));
      if (old) await RecipeStore.remove('photos', old);
      await draw();
    }

    function place(node, part) {
      const at = book.cover.at[part];
      node.style.left = at.x + '%';
      node.style.top = at.y + '%';
    }

    /** Lets a part of the preview be dragged, or nudged with the arrow keys. */
    function movable(node, part, sheet) {
      node.tabIndex = 0;
      node.setAttribute('role', 'button');
      node.setAttribute('aria-label', 'Move the ' + NAMES[part].toLowerCase());
      node.draggable = false;
      let from = null;
      const moveTo = (x, y) => {
        Object.assign(book.cover.at[part], { x: Math.round(limit(x, 0, 100) * 10) / 10, y: Math.round(limit(y, 0, 100) * 10) / 10 });
        place(node, part);
      };
      node.addEventListener('pointerdown', e => {
        e.preventDefault();
        node.setPointerCapture(e.pointerId);
        from = { px: e.clientX, py: e.clientY, x: book.cover.at[part].x, y: book.cover.at[part].y, moved: false };
      });
      node.addEventListener('pointermove', e => {
        if (!from) return;
        const rect = sheet.getBoundingClientRect();
        const x = from.x + (e.clientX - from.px) / rect.width * 100;
        const y = from.y + (e.clientY - from.py) / rect.height * 100;
        from.moved = from.moved || Math.abs(e.clientX - from.px) + Math.abs(e.clientY - from.py) > 4;
        // Settle on the middle when close to it
        if (from.moved) moveTo(Math.abs(x - 50) < 2 ? 50 : x, y);
      });
      const drop = async () => {
        if (!from) return;
        const moved = from.moved;
        from = null;
        chosen = part;
        if (moved) await store(book.cover);
        await draw();
      };
      node.addEventListener('pointerup', drop);
      node.addEventListener('pointercancel', drop);
      node.addEventListener('keydown', async e => {
        const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!step) return;
        e.preventDefault();
        moveTo(book.cover.at[part].x + step[0], book.cover.at[part].y + step[1]);
        await store(book.cover);
      });
    }

    function controls(parts) {
      if (!parts.includes(chosen)) chosen = 'title';
      const at = book.cover.at[chosen];
      const nudge = (dx, dy) => () => {
        at.x = limit(at.x + dx, 0, 100);
        at.y = limit(at.y + dy, 0, 100);
        change({});
      };
      const range = chosen === 'photo' ? { key: 'w', min: 20, max: 100, step: 1, label: 'Size' }
        : chosen === 'title' ? { key: 'size', min: 4, max: 18, step: 0.5, label: 'Size' }
          : { key: 'size', min: 2, max: 7, step: 0.2, label: 'Size' };
      const slider = el('input', { type: 'range', min: range.min, max: range.max, step: range.step, 'aria-label': NAMES[chosen] + ' size',
        oninput: e => {
          at[range.key] = Number(e.target.value);
          const node = body.querySelector('.book-cover__' + chosen);
          if (chosen === 'photo') node.style.width = at.w + '%'; else node.style.fontSize = at.size + 'cqw';
        },
        onchange: () => store(book.cover) });
      slider.value = at[range.key];
      return el('section', { class: 'card' }, el('h3', { text: 'Arrange' }),
        el('div', { class: 'chips' }, parts.map(part => button(NAMES[part], () => { chosen = part; draw(); }, 'chip', { 'aria-pressed': String(chosen === part) }))),
        el('label', { class: 'scale-row' }, 'Size', slider),
        el('div', { class: 'toolbar nudge' },
          button('←', nudge(-1, 0), '', { 'aria-label': 'Move left' }), button('→', nudge(1, 0), '', { 'aria-label': 'Move right' }),
          button('↑', nudge(0, -1), '', { 'aria-label': 'Move up' }), button('↓', nudge(0, 1), '', { 'aria-label': 'Move down' }),
          button('Center', () => { at.x = 50; change({}); })),
        chosen === 'title' ? el('div', { class: 'chips', role: 'group', 'aria-label': 'Title color' },
          COLORS.map(([value, label]) => button(label, () => change({ color: value }), 'chip', { 'aria-pressed': String(book.cover.color === value) }))) : '');
    }

    async function draw() {
      if (!book.cover) {
        body.textContent = '';
        body.append(el('h2', { text: 'Cover page' }),
          el('p', { class: 'muted', text: 'A page printed before the contents, with a picture, the title and a few words.' }),
          button('Add a cover page', async () => {
            await store(RecipeCore.cleanCover({ at: RecipeCore.coverLayout(0.75) }));
            await draw();
          }, 'btn--primary btn--wide'));
        return;
      }
      const img = await picture();
      const sheet = RecipePrint.coverPage(book.cover, book.name, img);
      sheet.classList.add('book-cover--edit');
      const parts = ['photo', 'title', 'text'].filter(part => sheet.querySelector('.book-cover__' + part));
      parts.forEach(part => movable(sheet.querySelector('.book-cover__' + part), part, sheet));

      const file = el('input', { type: 'file', accept: 'image/*', hidden: true, onchange: () => { if (file.files[0]) setPicture(file.files[0]); } });
      const withPhotos = book.recipe_ids.map(rid => RecipeApp.findRecipe(rid)).filter(r => r && r.photo_ids.length);
      const borrow = el('select', { 'aria-label': 'Use a picture from a recipe', onchange: async e => {
        const stored = await RecipeStore.get('photos', e.target.value);
        // The cover gets its own copy, so removing it never touches the recipe
        if (stored) setPicture((await RecipeSync.fullPhoto(stored.id)) || stored.thumb);
      } }, el('option', { value: '', text: 'Use a recipe’s picture…' }), withPhotos.map(r => el('option', { value: r.photo_ids[0], text: r.title })));

      const title = el('input', { 'aria-label': 'Title on the cover', placeholder: book.name, maxlength: 100, onchange: e => change({ title: e.target.value.trim() }) });
      title.value = book.cover.title;
      const words = el('textarea', { 'aria-label': 'Words at the bottom', placeholder: 'Words for the bottom of the page (optional)', rows: 3, maxlength: 600,
        onchange: e => change({ text: e.target.value.trim() }) });
      words.value = book.cover.text;

      body.textContent = '';
      body.append(el('h2', { text: 'Cover page' }),
        el('p', { class: 'muted', text: 'Drag the picture, title or words to move them.' }),
        el('div', { class: 'cover-preview' }, sheet),
        controls(parts),
        el('section', { class: 'card' }, el('h3', { text: 'On the cover' }),
          el('label', { class: 'field' }, 'Title', title),
          el('label', { class: 'field' }, 'Words', words),
          el('div', { class: 'toolbar' },
            button(book.cover.photo_id ? 'Change picture' : 'Add picture', () => file.click()),
            book.cover.photo_id ? button('Remove picture', async () => {
              await RecipeStore.remove('photos', book.cover.photo_id);
              change({ photo_id: '' });
            }) : ''),
          withPhotos.length ? borrow : '', file),
        el('div', { class: 'actions' },
          button('Reset layout', async () => {
            const size = book.cover.photo_id && image ? image.naturalHeight / image.naturalWidth : 0.75;
            change({ at: RecipeCore.coverLayout(size), color: 'white' });
          }),
          button('Remove cover page', async () => {
            const ok = await SuiteDialog.confirm('Its picture and words are removed. The cookbook and its recipes stay.',
              { title: 'Remove the cover page?', confirmLabel: 'Remove cover', danger: true });
            if (!ok) return;
            if (book.cover.photo_id) await RecipeStore.remove('photos', book.cover.photo_id);
            await store(null);
            go('#/book/' + book.id);
          }, 'btn--danger')));
    }

    view.append(body);
    draw();
  }

  RecipeApp.screens.cover = { render };
})();
