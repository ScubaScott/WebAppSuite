// Recipes shared link page v1.0: shows one recipe read-only to whoever holds the link.
(function () {
  'use strict';
  const APP_VERSION = '1.0';
  document.getElementById('version').textContent = 'v' + APP_VERSION;

  const view = document.getElementById('view');
  const token = new URLSearchParams(location.search).get('t') || '';
  const api = '../api/recipes-public.php?t=' + encodeURIComponent(token);

  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }

  function show(recipe, hasPhoto) {
    document.title = recipe.title;
    let factor = 1;
    const list = el('ul', '', 'ingredients');
    const note = el('p', 'Times and pan sizes do not scale.', 'note');

    function draw() {
      note.hidden = Math.abs(factor - 1) < 1e-9;
      list.textContent = '';
      recipe.ingredients.forEach(line => {
        if (line.type === 'heading') { list.appendChild(el('li', line.item, 'ingredients__heading')); return; }
        const s = RecipeScaler.scale(line, factor);
        const li = list.appendChild(el('li'));
        const amount = (s.quantity + ' ' + s.unit).trim();
        if (amount) li.appendChild(el('strong', amount + ' '));
        li.appendChild(document.createTextNode(line.item + (line.note ? ', ' + line.note : '')));
      });
    }

    const scale = el('input', '', 'scale-input');
    scale.value = '1';
    scale.inputMode = 'decimal';
    scale.setAttribute('aria-label', 'Scale');
    scale.addEventListener('input', () => {
      const value = RecipeParser.number(scale.value.replace(',', '.'));
      if (value > 0 && value <= 100) { factor = value; draw(); }
    });
    const scaleRow = el('label', '', 'scale-row card');
    scaleRow.append('Scale', scale, '×');

    view.textContent = '';
    if (hasPhoto) {
      const img = el('img', '', 'cover');
      img.alt = recipe.title;
      img.src = api + '&photo=1';
      view.appendChild(img);
    }
    view.appendChild(el('h2', recipe.title));
    if (recipe.description) view.appendChild(el('p', recipe.description, 'pre'));
    const facts = [];
    if (recipe.servings.amount) facts.push('Makes ' + recipe.servings.amount + ' ' + recipe.servings.label);
    if (RecipeCore.totalMinutes(recipe)) facts.push(RecipeCore.minutesText(RecipeCore.totalMinutes(recipe)));
    if (facts.length) view.appendChild(el('p', facts.join('  ·  '), 'muted'));
    view.append(scaleRow);
    const section = (title, ...kids) => {
      const card = el('section', '', 'card');
      card.append(el('h3', title), ...kids);
      view.appendChild(card);
    };
    if (recipe.ingredients.length) section('Ingredients', list);
    if (recipe.steps.length) {
      const steps = el('ol', '', 'steps');
      recipe.steps.forEach(step => steps.appendChild(el('li', step, 'pre')));
      section('Directions', note, steps);
    }
    if (recipe.notes) section('Notes', el('p', recipe.notes, 'pre'));
    const url = RecipeCore.safeUrl(recipe.source.url);
    if (url || recipe.source.name) {
      const from = el('p', 'From ', 'muted');
      if (url) {
        const a = el('a', recipe.source.name || new URL(url).hostname);
        a.href = url;
        a.rel = 'noopener noreferrer';
        from.appendChild(a);
      } else from.append(recipe.source.name);
      view.appendChild(from);
    }
    const print = el('button', 'Print', 'btn btn--wide');
    print.type = 'button';
    print.addEventListener('click', () => RecipePrint.recipe(recipe, factor, hasPhoto ? api + '&photo=1' : ''));
    view.appendChild(print);
    draw();
  }

  async function load() {
    try {
      const res = await fetch(api, { cache: 'no-store' });
      const body = await res.json();
      if (!body.success) throw new Error(body.error);
      show(body.recipe, body.hasPhoto);
    } catch (e) {
      view.textContent = '';
      view.appendChild(el('p', e instanceof SyntaxError || e instanceof TypeError ? 'The recipe could not be loaded. Reload the page.' : e.message, 'empty'));
    }
  }

  load();
})();
