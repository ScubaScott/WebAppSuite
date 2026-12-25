// Recipes cook mode v1.0: large text, the screen kept on, ingredients and steps checked off as you go, and timers
// taken from the times written in the directions. Progress is remembered for half a day.
(function () {
  'use strict';
  const { el, button, go, save } = RecipeApp;

  const KEY = 'recipesCook';
  const KEEP_MS = 12 * 3600000;
  let lock = null;
  let lockLine = null;

  function progress(id) {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY));
      if (saved && saved.id === id && Date.now() - saved.at < KEEP_MS) return saved;
    } catch (e) { /* start over */ }
    return { id, factor: 1, units: RecipeApp.data.settings.units || '', ingredients: [], steps: [] };
  }

  function keep(state) {
    try { localStorage.setItem(KEY, JSON.stringify(Object.assign(state, { at: Date.now() }))); } catch (e) { /* this visit only */ }
  }

  const cooking = () => location.hash.startsWith('#/cook/');

  function showLock() {
    if (lockLine) lockLine.textContent = lock ? 'The screen stays on while you cook.' : 'This device may let the screen turn off.';
  }

  async function wake() {
    if (!lock && navigator.wakeLock && cooking() && !document.hidden) {
      try {
        lock = await navigator.wakeLock.request('screen');
        lock.addEventListener('release', () => { lock = null; showLock(); });
      } catch (e) { lock = null; }
    }
    showLock();
  }

  document.addEventListener('visibilitychange', wake);
  window.addEventListener('hashchange', () => { if (!cooking() && lock) lock.release().catch(() => {}); });

  /** Called by the recipe screen: cook at the scale and units being looked at. */
  RecipeApp.cook = (id, factor, units) => {
    const state = progress(id);
    keep(Object.assign(state, { factor, units }));
    go('#/cook/' + id);
  };

  function render(view, id) {
    const recipe = RecipeApp.findRecipe(id);
    if (!recipe) {
      view.append(el('p', { class: 'empty', text: 'This recipe is not here.' }));
      return;
    }
    const state = progress(id);
    const toggle = (list, index) => {
      const at = list.indexOf(index);
      if (at < 0) list.push(index); else list.splice(at, 1);
      keep(state);
    };

    const ingredients = el('div', {}, recipe.ingredients.map((line, index) => {
      if (line.type === 'heading') return el('h4', { text: line.item });
      const shown = RecipeScaler.scale(line, state.factor, state.units);
      const amount = (shown.quantity + ' ' + shown.unit).trim();
      return el('label', { class: 'cook-item' },
        el('input', { type: 'checkbox', checked: state.ingredients.includes(index), onchange: () => toggle(state.ingredients, index) }),
        el('span', {}, amount ? el('strong', { text: amount + ' ' }) : '', line.item, line.note ? ', ' + line.note : ''));
    }));

    const steps = el('ol', { class: 'cook-steps' });
    function drawSteps() {
      const next = recipe.steps.findIndex((s, i) => !state.steps.includes(i));
      steps.textContent = '';
      recipe.steps.forEach((step, index) => {
        const done = state.steps.includes(index);
        steps.append(el('li', { class: (done ? 'is-done' : '') + (index === next ? ' is-next' : '') },
          button(step, () => { toggle(state.steps, index); drawSteps(); }, 'cook-step pre', { 'aria-pressed': String(done) }),
          el('div', { class: 'chips' }, RecipeCore.durations(step).map(d =>
            button('⏱ ' + d.text, () => RecipeTimers.start(recipe.title + ', step ' + (index + 1) + ' (' + d.text + ')', d.seconds), 'chip')))));
      });
    }

    async function ownTimer() {
      const typed = await SuiteDialog.prompt('How many minutes?', { title: 'New timer', placeholder: '10', maxLength: 5, confirmLabel: 'Start timer' });
      if (typed === null) return;
      const minutes = Number(String(typed).replace(',', '.'));
      if (minutes > 0 && minutes <= 1440) RecipeTimers.start(recipe.title + ' (' + minutes + ' min)', Math.round(minutes * 60));
      else await SuiteDialog.alert('Type a number of minutes, such as 10.', { title: 'No timer started' });
    }

    lockLine = el('p', { class: 'muted' });
    view.append(el('div', { class: 'cook' },
      el('h2', { text: recipe.title }),
      lockLine,
      recipe.ingredients.length ? el('section', { class: 'card' }, el('h3', { text: 'Ingredients' }), ingredients) : '',
      recipe.steps.length ? el('section', { class: 'card' }, el('h3', { text: 'Directions' }),
        el('p', { class: 'muted', text: 'Tap a step when it is done. Timers ring only while this app is open.' }), steps) : '',
      el('div', { class: 'toolbar' }, button('+ Timer', ownTimer),
        button('Clear checks', () => { state.ingredients = []; state.steps = []; keep(state); RecipeApp.refresh(); })),
      button('I made this', async () => {
        if (!(await RecipeApp.madeIt(recipe))) return;
        localStorage.removeItem(KEY);
        go('#/recipe/' + recipe.id);
      }, 'btn--primary btn--wide')));
    drawSteps();
    wake();
  }

  /** Asks for a note and records that the recipe was made today. Resolves false when cancelled. */
  RecipeApp.madeIt = async recipe => {
    const note = await SuiteDialog.prompt('Anything to remember for next time? You can leave it empty.',
      { title: 'You made ' + recipe.title, maxLength: 300, confirmLabel: 'Save' });
    if (note === null) return false;
    const today = new Date();
    const date = [today.getFullYear(), today.getMonth() + 1, today.getDate()].map(n => String(n).padStart(2, '0')).join('-');
    Object.assign(recipe, { made: RecipeCore.cleanMade([{ date, note }].concat(recipe.made || [])), updated_at: RecipeStore.now() });
    await save('recipes', recipe);
    return true;
  };

  RecipeApp.screens.cook = { render };
})();
