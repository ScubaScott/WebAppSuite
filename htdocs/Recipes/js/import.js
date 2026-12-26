// Recipes import screen v1.3: a recipe from a web link, pasted text or photos of a page. Each way produces a draft
// that opens in the editor for checking; nothing is saved until Save there.
(function () {
  'use strict';
  const { el, button, data, go } = RecipeApp;

  let shared = null;                 // text or a link handed over by the phone's share menu

  /** Tags whose name the page's keywords mention. */
  function matchTags(keywords) {
    const words = new Set((keywords || []).map(k => k.toLowerCase()));
    return data.tags.filter(t => !t.deleted && words.has(t.name.toLowerCase())).map(t => t.id);
  }

  /** Recipes that look like the one being imported. */
  function duplicates(title, url) {
    const name = title.trim().toLowerCase();
    return data.recipes.filter(r => !r.deleted && ((url && r.source.url === url) || (name && r.title.trim().toLowerCase() === name)))
      .map(r => r.title);
  }

  /** Opens the editor on what was read. */
  async function review(fields, meta) {
    if (localStorage.getItem(DRAFT_KEY)) {
      const ok = await SuiteDialog.confirm('You have a recipe with unsaved changes. Importing replaces those changes.',
        { title: 'Replace the unsaved recipe?', confirmLabel: 'Replace', danger: true, defaultCancel: true });
      if (!ok) return;
    }
    const recipe = Object.assign(RecipeCore.emptyRecipe(), fields,
      { source: { name: meta.sourceName || '', url: meta.url || '' }, photo_ids: meta.photoIds || [], tag_ids: matchTags(fields.keywords) });
    delete recipe.image;
    delete recipe.keywords;
    const model = RecipeApp.editorModel(recipe);
    const found = meta.checks || { lines: [], words: [], notes: [] };
    model.ingredients.forEach((line, i) => {
      if (!recipe.ingredients[i]) return;
      const why = found.lines[i] || [];
      if (why.length) line.why = why;
      if (why.length || RecipeTextImport.unsure(recipe.ingredients[i])) line.unsure = true;
    });
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ key: 'new', model, review: {
      note: meta.note || '', text: (meta.text || '').slice(0, 20000), duplicates: duplicates(recipe.title, recipe.source.url),
      words: found.words, checks: found.notes, photo: !!meta.checks
    } }));
    go('#/new');
  }

  /* ------------------------------------------------------------- web link */

  async function ask(action, url) {
    const user = RecipeApp.sessionUser();
    let res;
    try {
      res = await fetch('../api/recipes-import.php?action=' + action + '&u=' + encodeURIComponent(url) + '&token=' + encodeURIComponent(user.token),
        { headers: { Authorization: 'Bearer ' + user.token }, cache: 'no-store' });
    } catch (e) {
      throw new Error('You appear to be offline.');
    }
    if (action === 'image') return res.ok && (res.headers.get('content-type') || '').startsWith('image/') ? res.blob() : null;
    let body = null;
    try { body = await res.json(); } catch (e) { /* the host's security check or an error page */ }
    if (!body || !body.success) throw new Error((body && body.error) || 'The server did not answer properly. Reload and try again.');
    return body;
  }

  async function fromLink(raw, status) {
    const user = RecipeApp.sessionUser();
    if (!user || !user.token) throw new Error('Sign in (under the gear) to import from a link. Or copy the recipe and use Paste text.');
    const url = RecipeSchemaImport.cleanUrl(RecipeCore.safeUrl(raw));
    if (!url) throw new Error('Enter a web address, such as https://example.com/recipe.');
    status('Getting the page…');
    const page = await ask('page', url);
    const doc = new DOMParser().parseFromString(page.html, 'text/html');     // runs no scripts and loads nothing
    const found = RecipeSchemaImport.fromDocument(doc);
    const fields = found.fields;
    if (!fields.ingredients.length && !fields.steps.length) throw new Error('No recipe was found on that page. Copy the recipe text and use Paste text.');
    const photoIds = [];
    if (fields.image) {
      status('Getting the picture…');
      try {
        const blob = await ask('image', new URL(fields.image, page.url).href);
        if (blob) photoIds.push((await RecipePhotos.add(blob)).id);
      } catch (e) { /* the recipe is still worth keeping without its picture */ }
    }
    status('');
    const source = RecipeSchemaImport.cleanUrl(page.url) || url;
    await review(fields, { url: source, sourceName: new URL(source).hostname.replace(/^www\./, ''), photoIds, text: found.text,
      note: found.fromText ? 'This page has no recipe data, so its text was read. Check everything carefully.' : '' });
  }

  /* ----------------------------------------------------------------- text */

  async function fromText(text, extra) {
    const fields = RecipeTextImport.parse(text);
    if (!fields.ingredients.length && !fields.steps.length && !fields.title) throw new Error('No recipe was found in that text.');
    await review(fields, Object.assign({ text }, extra));
  }

  /* --------------------------------------------------------------- photos */

  /** Text read from a photo: repaired, parsed, and checked for spelling, amounts and units. */
  async function fromReading(reading, photoIds) {
    const fixed = RecipeOcrCheck.repair(reading.text);
    const fields = RecipeTextImport.parse(fixed.text);
    if (!fields.ingredients.length && !fields.steps.length && !fields.title) throw new Error('No printed recipe was found in that picture.');
    const checks = RecipeOcrCheck.check(fields, reading.words, fixed.changes);
    // A line under the title that names a tag ("Dessert") picks that tag
    const under = fields.description.split('\n').map(l => l.trim()).filter(Boolean);
    fields.keywords = under;
    fields.description = under.filter(l => !matchTags([l]).length).join('\n');
    await review(fields, { text: reading.text, photoIds, checks,
      note: checks.poor ? 'This picture was hard to read. A closer, sharper picture in good light will do much better.' : '' });
  }

  const MAX_SIDE = 2400;

  /** One picture to be read: turn it and drag a box around the part wanted. */
  function pageEditor(image, remove) {
    let turns = 0;
    let crop = null;                  // { x, y, w, h } as fractions of the turned picture
    let start = null;
    const source = document.createElement('canvas');
    const view = el('canvas', { class: 'crop', 'aria-label': 'Photo page. Drag to choose the part to read.' });

    function draw() {
      const scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height));
      const w = Math.round(image.width * scale), h = Math.round(image.height * scale);
      source.width = turns % 2 ? h : w;
      source.height = turns % 2 ? w : h;
      const ctx = source.getContext('2d');
      ctx.translate(source.width / 2, source.height / 2);
      ctx.rotate(turns * Math.PI / 2);
      ctx.drawImage(image, -w / 2, -h / 2, w, h);
      paint();
    }

    function paint() {
      view.width = source.width;
      view.height = source.height;
      const ctx = view.getContext('2d');
      ctx.drawImage(source, 0, 0);
      if (!crop) return;
      const x = crop.x * view.width, y = crop.y * view.height, w = crop.w * view.width, h = crop.h * view.height;
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(0, 0, view.width, view.height);
      ctx.drawImage(source, x, y, w, h, x, y, w, h);
      ctx.strokeStyle = '#b3122f';
      ctx.lineWidth = Math.max(3, view.width / 150);
      ctx.strokeRect(x, y, w, h);
    }

    function point(e) {
      const box = view.getBoundingClientRect();
      const clamp = v => Math.max(0, Math.min(1, v));
      return { x: clamp((e.clientX - box.left) / box.width), y: clamp((e.clientY - box.top) / box.height) };
    }

    view.addEventListener('pointerdown', e => { start = point(e); view.setPointerCapture(e.pointerId); });
    view.addEventListener('pointermove', e => {
      if (!start) return;
      const p = point(e);
      crop = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) };
      paint();
    });
    const end = () => {
      start = null;
      if (crop && (crop.w < 0.05 || crop.h < 0.05)) { crop = null; paint(); }        // a tap clears the box
    };
    view.addEventListener('pointerup', end);
    view.addEventListener('pointercancel', end);

    const node = el('div', { class: 'card' }, view, el('div', { class: 'toolbar' },
      button('Turn', () => { turns = (turns + 1) % 4; crop = null; draw(); }),
      button('Whole page', () => { crop = null; paint(); }),
      button('Remove', () => remove(api), 'btn--danger')));
    const api = {
      node,
      /** The whole picture, turned as chosen. */
      whole: () => source,
      /** The chosen part of the picture. */
      result() {
        const c = crop || { x: 0, y: 0, w: 1, h: 1 };
        const out = document.createElement('canvas');
        out.width = Math.max(1, Math.round(c.w * source.width));
        out.height = Math.max(1, Math.round(c.h * source.height));
        out.getContext('2d').drawImage(source, Math.round(c.x * source.width), Math.round(c.y * source.height), out.width, out.height,
          0, 0, out.width, out.height);
        return out;
      }
    };
    draw();
    return api;
  }

  function photoCard(status) {
    let pages = [];
    const box = el('div', {});
    const keep = el('input', { type: 'checkbox', checked: true });
    const tools = el('div', { hidden: true },
      el('p', { class: 'muted', text: 'Drag on a picture to read only that part. Printed text reads best; handwriting does not.' }),
      el('label', { class: 'check' }, keep, 'Keep the photo as the recipe picture'),
      button('Read the text', read, 'btn--primary btn--wide'));
    async function addPages(event) {
      const input = event.target;
      const files = [...input.files];
      input.value = '';
      for (const file of files.slice(0, RecipeCore.PHOTOS_MAX - pages.length)) {
        try {
          const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
          const page = pageEditor(image, gone => { pages = pages.filter(p => p !== gone); gone.node.remove(); tools.hidden = !pages.length; });
          pages.push(page);
          box.append(page.node);
        } catch (e) {
          status('That picture could not be opened.');
        }
      }
      tools.hidden = !pages.length;
    }
    const input = el('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, id: 'importPhotos', onchange: addPages });
    const camera = el('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true, id: 'importCamera', onchange: addPages });

    async function read(event) {
      const btn = event.currentTarget;
      btn.disabled = true;
      try {
        const reading = await TesseractTextReader.read(pages.map(p => p.result()), status);
        const photoIds = [];
        if (keep.checked) {
          for (const canvas of pages.map(p => p.whole())) {
            const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.9));
            photoIds.push((await RecipePhotos.add(blob)).id);
          }
        }
        status('');
        await fromReading(reading, photoIds);
      } catch (err) {
        status(err.message || 'The text could not be read.');
      }
      btn.disabled = false;
    }

    return el('section', { class: 'card' }, el('h3', { text: 'From a photo' }),
      el('div', { class: 'toolbar' }, button('Take a photo', () => camera.click()), button('Choose a photo', () => input.click())),
      input, camera, box, tools);
  }

  /* --------------------------------------------------------------- screen */

  function render(view) {
    const statusLine = el('p', { class: 'note', role: 'status', hidden: true });
    const status = text => { statusLine.textContent = text; statusLine.hidden = !text; if (text) statusLine.scrollIntoView({ block: 'nearest' }); };
    const attempt = async (btn, work) => {
      btn.disabled = true;
      try { await work(); } catch (err) { status(err.message); }
      btn.disabled = false;
    };
    const link = el('input', { type: 'url', inputmode: 'url', 'aria-label': 'Recipe link', placeholder: 'https://…', id: 'importLink' });
    const area = el('textarea', { rows: 6, 'aria-label': 'Recipe text', placeholder: 'Paste the whole recipe here', id: 'importText' });
    const linkBtn = button('Get recipe', () => attempt(linkBtn, () => fromLink(link.value, status)), 'btn--primary btn--wide');
    const textBtn = button('Use this text', () => attempt(textBtn, () => fromText(area.value)), 'btn--primary btn--wide');

    view.append(el('h2', { text: 'Import a recipe' }), statusLine,
      el('section', { class: 'card' }, el('h3', { text: 'From a web page' }), el('label', { class: 'field' }, link), linkBtn),
      el('section', { class: 'card' }, el('h3', { text: 'Paste text' }), el('label', { class: 'field' }, area), textBtn),
      photoCard(status));

    if (shared) {
      const found = /https?:\/\/\S+/.exec(shared.url + ' ' + shared.text);
      if (found) { link.value = found[0]; linkBtn.click(); } else area.value = [shared.title, shared.text].filter(Boolean).join('\n');
      shared = null;
    }
    return { canLeave: async () => { TesseractTextReader.dispose(); return true; } };
  }

  // Text or a link shared to the installed app arrives in the address
  const params = new URLSearchParams(location.search);
  if (['title', 'text', 'url'].some(k => params.get(k))) {
    shared = { title: params.get('title') || '', text: params.get('text') || '', url: params.get('url') || '' };
    history.replaceState(null, '', location.pathname + '#/import');
  }

  RecipeApp.screens.import = { render };
})();
