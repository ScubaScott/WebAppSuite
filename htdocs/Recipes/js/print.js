// Recipes printing v1.0: builds a plain sheet for the printer (also Save as PDF) from one recipe or a cookbook.
// The sheet is hidden on screen; print.css shows only it on paper.
const RecipePrint = (function () {
  'use strict';

  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }

  function list(parent, tag, items) {
    const node = parent.appendChild(el(tag));
    items.forEach(([text, cls]) => node.appendChild(el('li', text, cls)));
  }

  /** One recipe at a factor, as elements. image: a loaded <img> or null. */
  function page(recipe, factor, image) {
    const out = el('article');
    out.appendChild(el('h1', recipe.title));
    const facts = [];
    if (recipe.servings.amount) facts.push(Number((recipe.servings.amount * factor).toFixed(2)) + ' ' + recipe.servings.label);
    [['Prep', recipe.prep_min], ['Cook', recipe.cook_min], ['Total', RecipeCore.totalMinutes(recipe)]]
      .forEach(([name, min]) => { if (min) facts.push(name + ' ' + RecipeCore.minutesText(min)); });
    if (Math.abs(factor - 1) > 1e-9) facts.push('Scaled ' + Number(factor.toFixed(2)) + '×');
    if (facts.length) out.appendChild(el('p', facts.join('  ·  ')));
    if (image) out.appendChild(image);
    if (recipe.description) out.appendChild(el('p', recipe.description, 'pre'));
    if (recipe.ingredients.length) {
      out.appendChild(el('h2', 'Ingredients'));
      list(out, 'ul', recipe.ingredients.map(line => {
        if (line.type === 'heading') return [line.item, 'heading'];
        const s = RecipeScaler.scale(line, factor);
        return [[s.quantity, s.unit, line.item].filter(Boolean).join(' ') + (line.note ? ', ' + line.note : '')];
      }));
    }
    if (recipe.steps.length) {
      out.appendChild(el('h2', 'Directions'));
      list(out, 'ol', recipe.steps.map(step => [step, 'pre']));
    }
    if (recipe.notes) { out.appendChild(el('h2', 'Notes')); out.appendChild(el('p', recipe.notes, 'pre')); }
    const source = recipe.source && (recipe.source.url || recipe.source.name);
    if (source) out.appendChild(el('p', 'From ' + source, 'source'));
    return out;
  }

  function sheet() {
    let node = document.getElementById('printSheet');
    if (!node) {
      node = el('div');
      node.id = 'printSheet';
      document.body.appendChild(node);
    }
    node.textContent = '';
    return node;
  }

  /** Waits for the pictures, then opens the print window. */
  async function send(node) {
    await Promise.all(Array.from(node.querySelectorAll('img')).map(img => img.decode().catch(() => {})));
    window.print();
  }

  /** Prints one recipe. imageUrl may be ''. */
  function recipe(rec, factor, imageUrl) {
    const node = sheet();
    let image = null;
    if (imageUrl) { image = el('img'); image.src = imageUrl; image.alt = ''; }
    node.appendChild(page(rec, factor, image));
    return send(node);
  }

  /** Prints a cookbook: a contents page, then each recipe on its own page with its picture. */
  async function cookbook(name, recipes) {
    const node = sheet();
    const cover = node.appendChild(el('article'));
    cover.appendChild(el('h1', name));
    list(cover, 'ol', recipes.map(r => [r.title]));
    for (const rec of recipes) {
      let image = null;
      const stored = rec.photo_ids.length ? await RecipeStore.get('photos', rec.photo_ids[0]) : null;
      if (stored) {
        image = el('img');
        image.alt = '';
        image.src = URL.createObjectURL((await RecipeSync.fullPhoto(stored.id)) || stored.thumb);
      }
      node.appendChild(page(rec, 1, image));
    }
    return send(node);
  }

  return { recipe, cookbook };
})();
