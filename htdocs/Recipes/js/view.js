// Recipes view screen v1.3: one recipe with its servings control, ingredients, steps, rating and photos.
// Scaling and the US or metric choice change only what is shown; the saved recipe is never altered.
(function () {
  'use strict';
  const { el, button, photo, data, save, go } = RecipeApp;

  function starRow(recipe, redraw) {
    return el('div', { class: 'star-row', role: 'group', 'aria-label': 'Rating' },
      [1, 2, 3, 4, 5].map(n => button(n <= recipe.rating ? '★' : '☆', async () => {
        await change(recipe, { rating: recipe.rating === n ? 0 : n });
        redraw();
      }, 'star', { 'aria-label': n + ' stars', 'aria-pressed': String(recipe.rating === n) })));
  }

  async function change(recipe, fields) {
    Object.assign(recipe, fields, { updated_at: RecipeStore.now() });
    await save('recipes', recipe);
  }

  function render(view, id) {
    const recipe = RecipeApp.findRecipe(id);
    if (!recipe) {
      view.append(el('p', { class: 'empty', text: 'This recipe is not here.' }));
      return;
    }
    const base = recipe.servings.amount;
    let factor = 1;
    let units = data.settings.units || '';
    const head = el('div', { class: 'recipe-head' });
    const scaleBox = el('div', { class: 'card' });
    const ingredients = el('ul', { class: 'ingredients' });
    const stepNote = el('p', { class: 'note', text: 'Times and pan sizes do not scale. Steps marked ⚠ name an amount that was not changed.' });
    const steps = el('ol', { class: 'steps' });

    function drawHead() {
      const times = [['Prep', recipe.prep_min], ['Cook', recipe.cook_min], ['Total', RecipeCore.totalMinutes(recipe)]]
        .filter(t => t[1]).map(t => t[0] + ' ' + RecipeCore.minutesText(t[1])).join('  ·  ');
      const tags = recipe.tag_ids.map(tid => data.tags.find(t => t.id === tid && !t.deleted)).filter(Boolean);
      const url = RecipeCore.safeUrl(recipe.source.url);
      const sourceName = recipe.source.name || (url ? new URL(url).hostname.replace(/^www\./, '') : '');
      head.textContent = '';
      head.append(
        el('div', { class: 'title-row' }, el('h2', { text: recipe.title }),
          button(recipe.favorite ? '♥' : '♡', async () => { await change(recipe, { favorite: !recipe.favorite }); drawHead(); },
            'heart', { 'aria-label': 'Favorite', 'aria-pressed': String(recipe.favorite) })),
        starRow(recipe, drawHead),
        recipe.description ? el('p', { class: 'pre', text: recipe.description }) : '',
        times ? el('p', { class: 'muted', text: times }) : '',
        sourceName ? el('p', { class: 'muted' }, 'From ',
          url ? el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', text: sourceName }) : sourceName) : '',
        tags.length ? el('div', { class: 'chips' }, tags.map(t => el('span', { class: 'tag', text: t.name }))) : '');
    }

    // Sets the scale and redraws what depends on it; the box being typed in is left alone
    function setFactor(value, typing) {
      factor = value;
      if (!typing) factorInput.value = Number(factor.toFixed(2));
      factorInput.removeAttribute('aria-invalid');
      drawServings();
      drawIngredients();
      drawSteps();
    }

    const factorInput = el('input', { class: 'scale-input', inputmode: 'decimal', 'aria-label': 'Scale', autocomplete: 'off',
      onfocus: e => e.target.select(),
      oninput: e => {
        const value = RecipeParser.number(e.target.value.replace(',', '.'));
        if (value > 0 && value <= 100) setFactor(value, true);
        else e.target.setAttribute('aria-invalid', 'true');
      },
      onblur: () => setFactor(factor) });
    const stepper = el('div', { class: 'stepper' });
    const unitRow = el('div', { class: 'chips unit-row', role: 'group', 'aria-label': 'Units' });
    function drawUnits() {
      unitRow.textContent = '';
      unitRow.append(...[['', 'As written'], ['us', 'US'], ['metric', 'Metric']].map(([value, label]) =>
        button(label, () => { units = value; drawUnits(); drawIngredients(); }, 'chip', { 'aria-pressed': String(units === value) })));
    }
    drawUnits();
    scaleBox.append(base ? stepper : '', el('label', { class: 'scale-row' }, 'Scale', factorInput, '\u00d7'), unitRow);

    function drawServings() {
      if (!base) return;
      const servings = Number((base * factor).toFixed(2));
      stepper.textContent = '';
      stepper.append(
        button('\u2212', () => setFactor(Math.max(1, Math.ceil(servings) - 1) / base), 'round', { 'aria-label': 'Fewer', disabled: servings <= 1 }),
        el('strong', { 'aria-live': 'polite', text: servings + ' ' + recipe.servings.label }),
        button('+', () => setFactor((Math.floor(servings) + 1) / base), 'round', { 'aria-label': 'More' }));
    }

    function drawIngredients() {
      ingredients.textContent = '';
      recipe.ingredients.forEach(line => {
        if (line.type === 'heading') {
          ingredients.append(el('li', { class: 'ingredients__heading', text: line.item }));
          return;
        }
        const shown = RecipeScaler.scale(line, factor, units);
        const amount = (shown.quantity + ' ' + shown.unit).trim();
        ingredients.append(el('li', {},
          amount ? el('strong', { text: amount + ' ' }) : '', line.item,
          line.note ? el('span', { class: 'muted', text: ', ' + line.note }) : ''));
      });
    }

    function drawSteps() {
      const scaled = Math.abs(factor - 1) > 1e-9;
      stepNote.hidden = !scaled;
      steps.textContent = '';
      recipe.steps.forEach(step => {
        steps.append(el('li', { class: 'pre' }, step,
          scaled && RecipeCore.mentionsAmount(step) ? el('span', { class: 'warn', title: 'Amount not scaled', text: ' ⚠' }) : ''));
      });
    }

    async function remove() {
      const ok = await SuiteDialog.confirm('It moves to Recently deleted in Settings, where you can restore it.',
        { title: 'Delete ' + recipe.title + '?', confirmLabel: 'Delete recipe', danger: true });
      if (!ok) return;
      await change(recipe, { deleted: true, deleted_at: RecipeStore.now() });
      go('#/');
    }

    async function print(withPhoto) {
      let url = '';
      if (withPhoto) {
        const stored = await RecipeStore.get('photos', recipe.photo_ids[0]);
        if (stored) url = URL.createObjectURL((await RecipeSync.fullPhoto(stored.id)) || stored.thumb);
      }
      await RecipePrint.recipe(recipe, factor, url, units);
    }
    const withPhoto = el('input', { type: 'checkbox', checked: true });
    const printCard = el('section', { class: 'card' }, el('h3', { text: 'Print' }),
      recipe.photo_ids.length ? el('label', { class: 'check' }, withPhoto, 'Include the photo') : '',
      button('Print or save as PDF', () => print(recipe.photo_ids.length > 0 && withPhoto.checked), 'btn--wide'));

    const madeBox = el('section', { class: 'card' });
    function drawMade() {
      const made = recipe.made || [];
      const day = date => new Date(date + 'T12:00:00').toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
      madeBox.textContent = '';
      madeBox.append(el('h3', { text: made.length ? 'Made ' + (made.length === 1 ? 'once' : made.length + ' times') : 'Made it' }),
        ...made.map((entry, index) => el('div', { class: 'made' },
          el('span', {}, el('strong', { text: day(entry.date) }), entry.note ? ' ' + entry.note : ''),
          button('\u2715', async () => {
            const ok = await SuiteDialog.confirm(day(entry.date) + (entry.note ? '\n' + entry.note : ''),
              { title: 'Remove this entry?', confirmLabel: 'Remove entry', danger: true });
            if (!ok) return;
            await change(recipe, { made: made.filter((m, i) => i !== index) });
            drawMade();
          }, 'small', { 'aria-label': 'Remove the entry of ' + day(entry.date) }))),
        button('I made this today', async () => { if (await RecipeApp.madeIt(recipe)) drawMade(); }, 'btn--wide'));
    }
    drawMade();

    view.append(
      recipe.photo_ids.length ? photo(recipe.photo_ids[0], 'full', 'cover', recipe.title) : '',
      head,
      recipe.ingredients.length || recipe.steps.length ? button('Start cooking', () => RecipeApp.cook(recipe.id, factor, units), 'btn--primary btn--wide cook-start') : '',
      scaleBox,
      recipe.ingredients.length ? el('section', { class: 'card' }, el('h3', { text: 'Ingredients' }), ingredients) : '',
      recipe.steps.length ? el('section', { class: 'card' }, el('h3', { text: 'Directions' }), stepNote, steps) : '',
      recipe.notes ? el('section', { class: 'card' }, el('h3', { text: 'Notes' }), el('p', { class: 'pre', text: recipe.notes })) : '',
      recipe.nutrition_text ? el('section', { class: 'card' }, el('h3', { text: 'Nutrition' }), el('p', { class: 'pre', text: recipe.nutrition_text })) : '',
      recipe.photo_ids.length > 1 ? el('div', { class: 'gallery' }, recipe.photo_ids.slice(1).map(pid => photo(pid, 'full', 'gallery__img'))) : '',
      madeBox, RecipeApp.cookbookCard(recipe.id), printCard, RecipeShare.card(recipe, () => factor, () => units),
      el('div', { class: 'actions' }, button('Edit', () => go('#/edit/' + recipe.id), 'btn--primary'), button('Delete', remove, 'btn--danger')));
    drawHead();
    setFactor(1);
  }

  RecipeApp.screens.recipe = { render };
})();
