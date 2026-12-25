// Recipes printing v1.3: builds a plain sheet for the printer (also Save as PDF) from one recipe or a cookbook.
// Pictures get soft edges, and a recipe's sits beside its ingredients. The sheet is hidden on screen; print.css shows
// only it on paper.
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
  function page(recipe, factor, image, units) {
    const out = el('article');
    out.appendChild(el('h1', recipe.title));
    const facts = [];
    if (recipe.servings.amount) facts.push(Number((recipe.servings.amount * factor).toFixed(2)) + ' ' + recipe.servings.label);
    [['Prep', recipe.prep_min], ['Cook', recipe.cook_min], ['Total', RecipeCore.totalMinutes(recipe)]]
      .forEach(([name, min]) => { if (min) facts.push(name + ' ' + RecipeCore.minutesText(min)); });
    if (Math.abs(factor - 1) > 1e-9) facts.push('Scaled ' + Number(factor.toFixed(2)) + '×');
    if (facts.length) out.appendChild(el('p', facts.join('  ·  ')));
    if (recipe.description) out.appendChild(el('p', recipe.description, 'pre'));
    if (image) { image.className = 'beside'; out.appendChild(image); }
    if (recipe.ingredients.length) {
      out.appendChild(el('h2', 'Ingredients'));
      list(out, 'ul', recipe.ingredients.map(line => {
        if (line.type === 'heading') return [line.item, 'heading'];
        const s = RecipeScaler.scale(line, factor, units);
        return [[s.quantity, s.unit, line.item].filter(Boolean).join(' ') + (line.note ? ', ' + line.note : '')];
      }));
    }
    if (recipe.steps.length) {
      out.appendChild(el('h2', 'Directions', 'clear'));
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

  /**
   * A copy of a picture whose edges fade into the paper. The fade is drawn into the picture itself, since printers
   * do not reliably honor CSS masks. Null when the picture cannot be read.
   */
  async function feathered(url) {
    if (!url) return null;
    const source = new Image();
    source.src = url;
    try { await source.decode(); } catch (e) { return null; }
    const canvas = document.createElement('canvas');
    const w = canvas.width = source.naturalWidth, h = canvas.height = source.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(source, 0, 0);
    const edge = Math.round(Math.min(w, h) * 0.08);
    // [gradient from the outer edge inwards, the strip it covers]
    [[[0, 0, edge, 0], [0, 0, edge, h]], [[w, 0, w - edge, 0], [w - edge, 0, edge, h]],
      [[0, 0, 0, edge], [0, 0, w, edge]], [[0, h, 0, h - edge], [0, h - edge, w, edge]]].forEach(([line, strip]) => {
      const fade = ctx.createLinearGradient(...line);
      fade.addColorStop(0, 'rgba(255,255,255,1)');
      fade.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = fade;
      ctx.fillRect(...strip);
    });
    const image = el('img');
    image.alt = '';
    image.src = canvas.toDataURL('image/jpeg', 0.92);
    return image;
  }

  /**
   * A cookbook's cover as a page: the picture with the title and words placed over it. Also the editor's preview,
   * so sizes are relative to the page. image: a loaded <img> or null.
   */
  function coverPage(cover, name, image) {
    const node = el('div', '', 'book-cover');
    const put = (child, part) => {
      const at = cover.at[part];
      child.classList.add('book-cover__' + part);
      child.style.left = at.x + '%';
      child.style.top = at.y + '%';
      if (at.w) child.style.width = at.w + '%';
      if (at.size) child.style.fontSize = at.size + 'cqw';
      node.appendChild(child);
    };
    if (image) { const copy = image.cloneNode(); copy.alt = ''; put(copy, 'photo'); }
    put(el('h1', cover.title || name, 'book-cover--' + cover.color), 'title');
    if (cover.text) put(el('p', cover.text), 'text');
    return node;
  }

  /** Waits for the pictures, then opens the print window. */
  async function send(node) {
    await Promise.all(Array.from(node.querySelectorAll('img')).map(img => img.decode().catch(() => {})));
    window.print();
  }

  /** Prints one recipe. imageUrl may be ''. */
  async function recipe(rec, factor, imageUrl, units) {
    const image = await feathered(imageUrl);
    const node = sheet();
    node.appendChild(page(rec, factor, image, units));
    return send(node);
  }

  /**
   * Prints a cookbook: its cover page if it has one (front: { cover, image (a URL) }), the contents, then each recipe. sections: [{ title, text, image (a URL),
   * recipes: [{ recipe, image (a URL) }] }]. A section with a picture or text opens on a page of its own.
   */
  async function cookbook(name, sections, units, front) {
    const frontImage = front ? await feathered(front.image) : null;
    if (frontImage) await frontImage.decode().catch(() => {});
    const node = sheet();
    if (front) node.appendChild(el('article')).appendChild(coverPage(front.cover, name, frontImage));
    const contents = node.appendChild(el('article'));
    contents.appendChild(el('h1', front ? 'Contents' : name));
    sections.forEach(section => {
      if (section.title) contents.appendChild(el('h2', section.title));
      list(contents, 'ul', section.recipes.map(r => [r.recipe.title]));
    });
    for (const section of sections) {
      let heading = '';
      if (section.text || section.image) {
        const divider = node.appendChild(el('article', '', 'divider'));
        if (section.title) divider.appendChild(el('h1', section.title));
        const image = await feathered(section.image);
        if (image) divider.appendChild(image);
        if (section.text) divider.appendChild(el('p', section.text, 'pre'));
      } else heading = section.title;
      for (const item of section.recipes) {
        const article = page(item.recipe, 1, await feathered(item.image), units);
        if (heading) article.prepend(el('p', heading, 'section-name'));
        heading = '';
        node.appendChild(article);
      }
    }
    return send(node);
  }

  return { recipe, cookbook, coverPage, feathered };
})();
