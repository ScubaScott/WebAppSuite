// Recipes read-only view v1.2: shows someone else's recipe with a scale box and printing. Used by the shared link page
// and by shared cookbooks. options: { image (an <img> or null), photoUrl() for printing, extra (elements after it), units ('us', 'metric' or '') }.
const RecipeReadonly = (function () {
  'use strict';

  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }

  function render(view, recipe, options) {
    let factor = 1;
    const list = el('ul', '', 'ingredients');
    const note = el('p', 'Times and pan sizes do not scale.', 'note');

    function draw() {
      note.hidden = Math.abs(factor - 1) < 1e-9;
      list.textContent = '';
      recipe.ingredients.forEach(line => {
        if (line.type === 'heading') { list.appendChild(el('li', line.item, 'ingredients__heading')); return; }
        const s = RecipeScaler.scale(line, factor, options.units);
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

    if (options.image) view.appendChild(options.image);
    view.appendChild(el('h2', recipe.title));
    if (recipe.tags && recipe.tags.length) {
      const labels = view.appendChild(el('div', '', 'labels'));
      labels.append(...recipe.tags.map(name => el('span', name, 'label')));
    }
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
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        from.appendChild(a);
      } else from.append(recipe.source.name);
      view.appendChild(from);
    }
    const print = el('button', 'Print', 'btn btn--wide');
    print.type = 'button';
    print.addEventListener('click', async () => RecipePrint.recipe(recipe, factor, options.photoUrl ? await options.photoUrl() : '', options.units));
    view.appendChild(print);
    if (options.extra) view.append(...options.extra);
    draw();
  }

  return { render };
})();
