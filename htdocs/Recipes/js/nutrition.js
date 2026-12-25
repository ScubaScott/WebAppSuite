// Recipes nutrition screen v1.1: the card on a recipe with its totals, and the screen where each ingredient is matched
// to a food (USDA search or typed figures), given a weight when one is needed, or left out. Figures are information
// only: there are no goals.
(function () {
  'use strict';
  const { el, button, data, save, go } = RecipeApp;
  const N = RecipeNutrition;

  const remembered = () => N.memory(data.recipes);

  function table(result, divide) {
    const row = n => el('tr', {}, el('th', { scope: 'row', text: n.label }),
      el('td', { text: result.total[n.key] === undefined ? '\u2013' : N.show(n, result.total[n.key] / divide) + (result.partial[n.key] ? ' *' : '') }));
    const rows = main => el('table', { class: 'nutrition' }, el('tbody', {}, N.NUTRIENTS.filter(n => n.main === main).map(row)));
    return el('div', {}, rows(true), el('details', {}, el('summary', { text: 'More nutrients' }), rows(false)),
      Object.keys(result.partial).length ? el('p', { class: 'note', text: '* At least one ingredient has no figure for this, so the real number is higher.' }) : '');
  }

  function summary(recipe) {
    const result = N.totals(recipe, remembered());
    const servings = recipe.servings.amount;
    if (!result.counted) return null;
    return el('div', {},
      el('p', { class: 'muted', text: (servings ? 'Per serving (1 of ' + servings + ')' : 'Whole recipe') + ', estimated from '
        + result.counted + ' of ' + result.of + ' ingredients' }),
      table(result, servings || 1),
      servings ? el('p', { class: 'muted', text: 'Whole recipe: ' + N.show(N.NUTRIENTS[0], result.total.calories || 0) }) : '');
  }

  /** The Nutrition card on a recipe: the recipe's own words, the estimate, and the way to set it up. */
  function card(recipe) {
    const lines = recipe.ingredients.some(l => l.type !== 'heading');
    if (!lines && !recipe.nutrition_text) return '';
    const totals = summary(recipe);
    return el('section', { class: 'card' }, el('h3', { text: 'Nutrition' }),
      recipe.nutrition_text ? el('p', { class: 'pre', text: recipe.nutrition_text }) : '',
      totals || '',
      lines ? button(totals ? 'Check ingredient matches' : 'Work out nutrition', () => go('#/nutrition/' + recipe.id), 'btn--wide') : '');
  }

  /* ------------------------------------------------------------- the server */

  async function ask(params) {
    const user = typeof SuiteProfile !== 'undefined' ? SuiteProfile.getUser() : null;
    if (!user || !user.token) throw new Error('Sign in (under the gear) to search USDA. You can still type the values.');
    let res, body;
    try {
      res = await fetch('../api/recipes-foods.php?' + new URLSearchParams(Object.assign({ token: user.token }, params)),
        { headers: { Authorization: 'Bearer ' + user.token }, cache: 'no-store' });
      body = await res.json();
    } catch (e) {
      throw new Error('The food search could not be reached. Check your connection, or type the values.');
    }
    if (!res.ok || !body.success) throw new Error(body.error || 'The food search failed.');
    return body;
  }

  /* ------------------------------------------------------------- the screen */

  function render(view, id) {
    const recipe = RecipeApp.findRecipe(id);
    if (!recipe) {
      view.append(el('p', { class: 'empty', text: 'This recipe is not here.' }));
      return;
    }
    const top = el('section', { class: 'card' });
    const list = el('div', {});
    let open = null;                                   // the line whose search or typing panel is showing

    // Saves a line's choice, along with the matches remembered for the other lines, so the recipe carries them all
    async function choose(line, food) {
      const known = remembered();
      recipe.ingredients.forEach(other => {
        if (other.type === 'heading') return;
        const match = other === line ? food : N.foodFor(other, known);
        if (match) other.food = match;
        else delete other.food;
      });
      recipe.updated_at = RecipeStore.now();
      await save('recipes', recipe);
      open = null;
      draw();
    }

    function searchPanel(line) {
      const box = el('input', { type: 'search', value: line.item.replace(/\([^)]*\)/g, '').trim(), 'aria-label': 'Food to search for', maxlength: 100 });
      const results = el('div', { class: 'food-results', 'aria-live': 'polite' });
      const say = message => { results.textContent = ''; results.append(el('p', { class: 'muted', text: message })); };
      async function pick(found) {
        say('Getting the figures\u2026');
        try {
          const { food } = await ask({ action: 'food', id: found.id });
          await choose(line, { for: N.itemKey(line.item), name: food.name, source: 'usda', basis: { amount: 100, unit: 'g' },
            values: food.values, portions: food.portions.map(p => N.portion(p.label, p.grams)) });
        } catch (err) {
          say(err.message);
        }
      }
      async function search() {
        if (!box.value.trim()) return;
        say('Searching\u2026');
        try {
          const { foods } = await ask({ action: 'search', q: box.value.trim() });
          if (!foods.length) { say('Nothing found. Try a simpler name, or type the values.'); return; }
          results.textContent = '';
          results.append(...foods.map(f => button('', () => pick(f), 'food-result')));
          [...results.children].forEach((node, i) => node.append(el('span', { text: foods[i].name }),
            el('small', { class: 'muted', text: foods[i].kcal === null ? '' : Math.round(foods[i].kcal) + ' kcal per 100 g' })));
        } catch (err) {
          say(err.message);
        }
      }
      box.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); search(); } });
      setTimeout(search, 0);
      return el('div', { class: 'food-panel' }, el('div', { class: 'food-search' }, box, button('Search', search, 'btn--primary')), results,
        el('p', { class: 'note', text: 'Figures from USDA FoodData Central.' }));
    }

    function typePanel(line, food) {
      const own = food && !food.skip && food.source === 'manual' ? food : null;
      const amount = el('input', { inputmode: 'decimal', value: own ? own.basis.amount : 1, 'aria-label': 'Amount the figures are for' });
      const unit = el('select', { 'aria-label': 'Unit the figures are for' },
        el('option', { value: '', text: '(one item)' }), RecipeUnits.IDS.map(u => el('option', { value: u, text: u })));
      unit.value = own ? own.basis.unit : line.unit || '';
      const inputs = {};
      const fields = N.NUTRIENTS.map(n => {
        inputs[n.key] = el('input', { inputmode: 'decimal', value: own && own.values[n.key] !== undefined ? own.values[n.key] : '' });
        return el('label', { class: 'field' }, n.label + ' (' + n.unit + ')', inputs[n.key]);
      });
      async function keep() {
        const values = {};
        N.NUTRIENTS.forEach(n => {
          const v = Number(inputs[n.key].value.trim().replace(',', '.'));
          if (inputs[n.key].value.trim() && v >= 0) values[n.key] = v;
        });
        const size = RecipeParser.number(amount.value.replace(',', '.'));
        const typed = N.cleanFood({ for: N.itemKey(line.item), name: line.item, source: 'manual',
          basis: { amount: size, unit: unit.value }, values, portions: [] }, line.item);
        if (!typed) {
          await SuiteDialog.alert('Give the amount the figures are for, and at least one figure.', { title: 'Not saved yet' });
          return;
        }
        await choose(line, typed);
      }
      return el('div', { class: 'food-panel' }, el('p', { class: 'muted', text: 'Copy the figures from a package label. Leave blank what it does not list.' }),
        el('div', { class: 'food-basis' }, 'The figures are for', amount, unit),
        el('div', { class: 'food-fields' }, fields), button('Save figures', keep, 'btn--primary btn--wide'));
    }

    // The food's measures that can stand for one of the line's unit: cup and spoon weights only suit a measured line
    const offered = (line, food) => food.portions.filter(p =>
      RecipeUnits.kind(line.unit) === 'volume' || RecipeUnits.kind(p.unit) !== 'volume');

    // Asks what one of the line's unit weighs, offering the food's own measures
    function weightRow(line, food) {
      const what = line.unit ? RecipeUnits.label(line.unit, 1) : 'item';
      const grams = el('input', { class: 'weigh-input', inputmode: 'decimal', 'aria-label': 'Grams in one ' + what,
        value: food.weigh && food.weigh.unit === (line.unit || '') ? food.weigh.grams : '' });
      const use = async value => {
        if (!(value > 0 && value <= 100000)) { grams.setAttribute('aria-invalid', 'true'); return; }
        await choose(line, Object.assign({}, food, { weigh: { unit: line.unit || '', grams: value } }));
      };
      return el('div', { class: 'weigh' },
        el('div', { class: 'weigh__row' }, 'One ' + what + ' weighs', grams, 'g', button('Use', () => use(Number(grams.value.replace(',', '.'))), 'small')),
        offered(line, food).length ? el('div', { class: 'chips' }, offered(line, food).map(p =>
          button(p.label + ' = ' + Math.round(p.grams * 10) / 10 + ' g', () => use(p.grams), 'chip'))) : '');
    }

    function row(line, known) {
      const food = N.foodFor(line, known), m = N.measure(line, food);
      const shown = RecipeScaler.scale(line, 1, '');
      const state = {
        ok: () => food.name + ' \u00b7 ' + (food.values.calories === undefined ? 'no calories listed' : Math.round(food.values.calories * m.mult) + ' kcal'),
        nomatch: () => 'Not matched yet',
        skip: () => 'Left out',
        noamount: () => food.name + ' \u00b7 not counted: the line has no amount',
        weight: () => food.name + ' \u00b7 needs a weight'
      }[m.status]();
      const toggle = kind => { open = open && open.id === line.id && open.kind === kind ? null : { id: line.id, kind }; draw(); };
      const showing = open && open.id === line.id ? open.kind : '';
      return el('section', { class: 'card food-line food-line--' + m.status },
        el('strong', { text: [shown.quantity, shown.unit, line.item].filter(Boolean).join(' ') }),
        el('p', { class: 'muted food-line__state', text: state }),
        food && !food.skip && (m.status === 'weight' || food.weigh) ? weightRow(line, food) : '',
        el('div', { class: 'chips' },
          button('Search', () => toggle('search'), 'chip', { 'aria-pressed': String(showing === 'search') }),
          button('Type values', () => toggle('type'), 'chip', { 'aria-pressed': String(showing === 'type') }),
          food && food.skip
            ? button('Include', () => choose(line, null), 'chip')
            : button('Leave out', () => choose(line, { for: N.itemKey(line.item), skip: true }), 'chip')),
        showing === 'search' ? searchPanel(line) : showing === 'type' ? typePanel(line, food) : '');
    }

    function draw() {
      const known = remembered();
      top.textContent = '';
      top.append(el('h2', { text: recipe.title }),
        summary(recipe) || el('p', { class: 'muted', text: 'Match the ingredients below to see the nutrition. Your choices are remembered for other recipes.' }));
      list.textContent = '';
      recipe.ingredients.forEach(line => {
        if (line.type === 'heading') list.append(el('h3', { class: 'food-heading', text: line.item }));
        else if (N.itemKey(line.item)) list.append(row(line, known));
      });
    }

    view.append(top, list);
    draw();
  }

  RecipeApp.screens.nutrition = { render };
  RecipeApp.nutritionCard = card;
})();
