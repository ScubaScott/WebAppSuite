// Recipes app v2.9: shared helpers, the in-memory copy of the records, the hash router and the recipe list.
// Screens are registered in RecipeApp.screens by view.js, editor.js and settings.js. A screen is
// render(container, id) and may return { canLeave() } to hold back navigation.
const APP_VERSION = '2.9';
const DRAFT_KEY = 'recipesDraft';        // unsaved editor work: { key: recipe id or 'new', model }
const OWNER_KEY = 'recipes_owner';       // the profile whose records are on this device

const RecipeApp = (function () {
  'use strict';

  const screens = {};
  const data = { recipes: [], groups: [], tags: [], cookbooks: [], settings: { id: 'settings', sort: 'title' } };
  const listState = { search: '', favorite: false, tagIds: [], filtersOpen: false };
  let current = null;                    // what the screen on show returned
  let currentHash = '';
  let listHash = '#/';                   // where Back goes from a recipe: the list or the cookbook it was opened from
  let urls = [];                         // object URLs of the screen on show

  /** Builds an element. props: class, text, on<event>, or any attribute; kids: elements or strings. */
  function el(tag, props, ...kids) {
    const node = document.createElement(tag);
    Object.entries(props || {}).forEach(([key, value]) => {
      if (value === undefined || value === null || value === false) return;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (key === 'value') node.value = value;
      else node.setAttribute(key, value === true ? '' : value);
    });
    kids.flat().forEach(kid => { if (kid !== null && kid !== undefined && kid !== false) node.append(kid); });
    return node;
  }

  function button(label, onclick, cls, extra) {
    return el('button', Object.assign({ type: 'button', class: 'btn ' + (cls || ''), text: label, onclick }, extra));
  }

  /** An <img> of a stored photo ('thumb' or 'full'). A full copy not yet on this device shows the thumbnail until it arrives. */
  function photo(id, size, cls, alt) {
    const img = el('img', { class: cls, alt: alt || '' });
    const show = blob => {
      const url = URL.createObjectURL(blob);
      urls.push(url);
      img.src = url;
    };
    RecipeStore.get('photos', id).then(async rec => {
      if (!rec) return;
      show(rec[size] || rec.thumb);
      if (size === 'full' && !rec.full) {
        const full = await RecipeSync.fullPhoto(id);
        if (full) show(full);
      }
    });
    return img;
  }

  /** Reads all records, adding the starter tags on first use. */
  async function load() {
    let groups = await RecipeStore.getAll('tag_groups');
    if (!groups.length) {
      const starters = RecipeCore.starterTags();
      for (const g of starters.groups) await RecipeStore.put('tag_groups', g);
      for (const t of starters.tags) await RecipeStore.put('tags', t);
      groups = starters.groups;
    }
    data.groups = groups;
    data.tags = await RecipeStore.getAll('tags');
    data.recipes = await RecipeStore.getAll('recipes');
    data.cookbooks = await RecipeStore.getAll('cookbooks');
    data.settings = (await RecipeStore.get('settings', 'settings')) || data.settings;
  }

  /** Saves a record and keeps the in-memory list in step. */
  async function save(store, record) {
    await RecipeStore.put(store, record);
    const list = { recipes: data.recipes, tags: data.tags, tag_groups: data.groups, cookbooks: data.cookbooks }[store];
    if (!list) return record;
    const index = list.findIndex(r => r.id === record.id);
    if (index < 0) list.push(record); else list[index] = record;
    return record;
  }

  const liveGroups = () => data.groups.filter(g => !g.deleted).sort((a, b) => a.sort - b.sort);
  const liveTags = groupId => data.tags.filter(t => !t.deleted && t.group_id === groupId)
    .sort((a, b) => a.name.localeCompare(b.name));
  const findRecipe = id => data.recipes.find(r => r.id === id && !r.deleted);

  function go(hash) {
    if (location.hash === hash) route(); else location.hash = hash;
  }

  /** Shows the screen named by the address. The list keeps the suite's Back to Apps link; other screens have Back. */
  async function route() {
    const hash = location.hash || '#/';
    if (current && current.canLeave && hash !== currentHash && !(await current.canLeave())) {
      history.replaceState(null, '', currentHash);
      return;
    }
    currentHash = hash;
    if (hash === '#/' || /^#\/(book|shared)\//.test(hash)) listHash = hash;
    const [, name = '', id = ''] = hash.split('/');
    const screen = screens[name] || screens[''];
    const home = screen === screens[''];
    urls.forEach(URL.revokeObjectURL);
    urls = [];
    document.getElementById('appsLink').hidden = !home;
    document.getElementById('backBtn').hidden = home;
    document.getElementById('gearBtn').hidden = !home;
    document.getElementById('gearSpacer').hidden = home;
    const view = document.getElementById('view');
    view.textContent = '';
    window.scrollTo(0, 0);
    current = screen.render(view, id) || null;
  }

  // Where Back goes from each screen
  function parentOf(hash) {
    const [, name, id] = hash.split('/');
    if ((name === 'edit' || name === 'cook' || name === 'nutrition') && id) return '#/recipe/' + id;
    if (name === 'tags' || name === 'deleted') return '#/settings';
    if (name === 'book' || name === 'shared') return '#/books';
    if (name === 'cover') return '#/book/' + id;
    if (name === 'recipe' || name === 'sharedrecipe') return listHash;
    return '#/';
  }

  /* -------------------------------------------------------------- account */

  const sessionUser = () => (typeof SuiteProfile !== 'undefined' ? SuiteProfile.getUser() : null);
  let onHold = false;                    // the signed-in profile was not allowed to replace this device's records
  let reconciling = null;

  /** Redraws the screen with fresh records. The editor is left alone so nothing being typed is lost. */
  async function refresh() {
    await load();
    if (/^#\/(new|edit)/.test(currentHash)) return;
    const scroll = window.scrollY;
    await route();
    window.scrollTo(0, scroll);
  }

  /**
   * Makes this device and the signed-in profile agree. Records stored for a different profile are only removed
   * after asking; records made while signed out join the profile that signs in.
   */
  function reconcile() {
    if (reconciling) return reconciling;
    reconciling = (async () => {
      const user = sessionUser();
      if (!user || !user.token) { RecipeSync.syncNow(); return; }
      const owner = localStorage.getItem(OWNER_KEY);
      if (owner && owner !== user.username) {
        const ok = await SuiteDialog.confirm('This device holds recipes for "' + owner + '".\nSigning in as "' + user.username +
          '" removes them from this device. Anything already synced stays on the server.',
          { title: 'Replace the recipes on this device?', confirmLabel: 'Remove and continue', danger: true, defaultCancel: true });
        if (!ok) { onHold = true; return; }
        await RecipeSync.detach();
        await RecipeStore.clearAll();
        localStorage.removeItem(DRAFT_KEY);
        data.settings = { id: 'settings', sort: 'title' };
        await refresh();
      }
      onHold = false;
      localStorage.setItem(OWNER_KEY, user.username);
      RecipeSync.attach(user.username);
    })().finally(() => { reconciling = null; });
    return reconciling;
  }

  /** One line saying where sync stands. */
  function syncText() {
    const user = sessionUser();
    const s = RecipeSync.state();
    if (!user || !user.token) return 'Not signed in: recipes stay on this device only.';
    if (onHold) return 'Paused: this device holds another profile\'s recipes.';
    if (s.status === 'syncing') return 'Syncing…';
    if (s.status === 'error') return 'Could not sync: ' + s.message;
    if (s.status === 'signed-out') return s.message;
    return 'Up to date' + (s.lastSyncedAt ? ' (' + new Date(s.lastSyncedAt).toLocaleString() + ')' : '') +
      (s.pending ? ', ' + s.pending + ' waiting to send' : '') + '.' + (s.photoMessage ? ' ' + s.photoMessage : '');
  }

  /* ------------------------------------------------------------- the list */

  /** Small labels naming a recipe's tags (in tag group order) and then its cookbooks; '' when it has neither. */
  function tagLabels(recipe) {
    const names = liveGroups().flatMap(group => liveTags(group.id).filter(t => recipe.tag_ids.includes(t.id)).map(t => t.name));
    const books = data.cookbooks.filter(c => !c.deleted && c.recipe_ids.includes(recipe.id)).map(c => c.name)
      .sort((a, b) => a.localeCompare(b));
    return names.length || books.length ? el('div', { class: 'labels' },
      names.map(name => el('span', { class: 'label', text: name })),
      books.map(name => el('span', { class: 'label label--book', text: name }))) : '';
  }

  function card(recipe) {
    const time = RecipeCore.minutesText(RecipeCore.totalMinutes(recipe));
    return el('a', { class: 'card recipe-card', href: '#/recipe/' + recipe.id },
      recipe.photo_ids.length ? photo(recipe.photo_ids[0], 'thumb', 'recipe-card__img')
        : el('div', { class: 'recipe-card__img recipe-card__img--none', 'aria-hidden': 'true', text: '🍲' }),
      el('div', { class: 'recipe-card__body' },
        el('h2', { text: recipe.title }),
        el('p', { class: 'muted' }, time,
          recipe.rating ? el('span', { class: 'stars', 'aria-label': recipe.rating + ' of 5 stars', text: ' ' + '★'.repeat(recipe.rating) }) : null),
        tagLabels(recipe)),
      recipe.favorite ? el('span', { class: 'recipe-card__fav', 'aria-label': 'Favorite', text: '♥' }) : null);
  }

  function renderList(view) {
    const results = el('div', { class: 'cards' });
    const filters = el('div', { class: 'filters card' });
    const filterBtn = button('', () => { listState.filtersOpen = !listState.filtersOpen; drawFilters(); }, 'chip');

    // A chosen tag that no recipe carries any more would hide everything with no pill to turn it off
    listState.tagIds = listState.tagIds.filter(id => data.recipes.some(r => !r.deleted && r.tag_ids.includes(id)));

    function drawResults() {
      results.textContent = '';
      const found = RecipeCore.find(data.recipes, data.tags,
        { search: listState.search, favorite: listState.favorite, tagIds: listState.tagIds, sort: data.settings.sort });
      if (!found.length) {
        const none = !data.recipes.some(r => !r.deleted);
        results.append(el('p', { class: 'empty', text: none ? 'No recipes yet. Add your first one.' : 'No recipes match.' }));
      }
      const group = liveGroups().find(g => g.id === data.settings.group_by);
      results.className = group && found.length ? '' : 'cards';
      if (!group || !found.length) {
        results.append(...found.map(card));
        return;
      }
      results.append(...RecipeCore.groupByTag(found, data.tags, group.id).map(section => el('div', { class: 'book-section' },
        el('h3', { text: section.title || 'No ' + group.name.toLowerCase() + ' tag' }),
        el('div', { class: 'cards' }, section.items.map(card)))));
    }

    function toggle(id) {
      const at = listState.tagIds.indexOf(id);
      if (at < 0) listState.tagIds.push(id); else listState.tagIds.splice(at, 1);
      drawFilters();
      drawResults();
    }

    function drawFilters() {
      const chosen = listState.tagIds.length + (listState.favorite ? 1 : 0);
      filterBtn.textContent = 'Tags' + (chosen ? ' (' + chosen + ')' : '');
      filterBtn.setAttribute('aria-expanded', listState.filtersOpen);
      filters.hidden = !listState.filtersOpen;
      filters.textContent = '';
      // Only tags that some recipe carries are offered
      const used = new Set(data.recipes.filter(r => !r.deleted).flatMap(r => r.tag_ids));
      filters.append(el('div', { class: 'chips' }, button('♥ Favorites', () => {
        listState.favorite = !listState.favorite;
        drawFilters();
        drawResults();
      }, 'chip', { 'aria-pressed': String(listState.favorite) })));
      if (!used.size) filters.append(el('p', { class: 'muted', text: 'No recipes are tagged yet.' }));
      liveGroups().forEach(group => {
        const tags = liveTags(group.id).filter(t => used.has(t.id));
        if (!tags.length) return;
        filters.append(el('div', {}, el('h3', { text: group.name }), el('div', { class: 'chips' },
          tags.map(t => button(t.name, () => toggle(t.id), 'chip', { 'aria-pressed': String(listState.tagIds.includes(t.id)) })))));
      });
      if (chosen) filters.append(button('Clear filters', () => { listState.tagIds = []; listState.favorite = false; drawFilters(); drawResults(); }));
    }

    const sort = el('select', { 'aria-label': 'Sort by', onchange: async e => {
      data.settings = Object.assign({}, data.settings, { sort: e.target.value, updated_at: RecipeStore.now(), deleted: false });
      await RecipeStore.put('settings', data.settings);
      drawResults();
    } }, [['title', 'A to Z'], ['newest', 'Newest'], ['updated', 'Recently changed'], ['rating', 'Top rated'], ['made', 'Recently made']]
      .map(([value, label]) => el('option', { value, text: label })));
    sort.value = data.settings.sort;

    const groupBy = el('select', { 'aria-label': 'Group by', onchange: async e => {
      data.settings = Object.assign({}, data.settings, { group_by: e.target.value, updated_at: RecipeStore.now(), deleted: false });
      await RecipeStore.put('settings', data.settings);
      drawResults();
    } }, el('option', { value: '', text: 'No grouping' }),
      liveGroups().map(g => el('option', { value: g.id, text: 'By ' + g.name.toLowerCase() })));
    groupBy.value = liveGroups().some(g => g.id === data.settings.group_by) ? data.settings.group_by : '';

    view.append(
      RecipeStore.isPersistent() ? '' : el('p', { class: 'note', text: 'This browser is not saving data. Recipes will be lost when the page closes.' }),
      RecipeSocial.banner(),
      el('div', { class: 'add-row' },
        button('+ New recipe', () => go('#/new'), 'btn--primary'),
        button('Import', () => go('#/import')),
        button('Cookbooks', () => go('#/books'))),
      el('input', { type: 'search', class: 'search', placeholder: 'Search recipes or ingredients', 'aria-label': 'Search recipes',
        value: listState.search, oninput: e => { listState.search = e.target.value; drawResults(); } }),
      el('div', { class: 'toolbar' }, filterBtn, groupBy, sort),
      filters,
      results);
    drawFilters();
    drawResults();
  }

  screens[''] = { render: renderList };

  async function start() {
    document.getElementById('version').textContent = 'v' + APP_VERSION;
    document.getElementById('backBtn').addEventListener('click', () => go(parentOf(currentHash)));
    document.getElementById('gearBtn').addEventListener('click', () => go('#/settings'));
    await RecipeStore.open();
    await load();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    // Pictures that no recipe or draft refers to are left over from discarded edits
    let draft = null;
    try { draft = JSON.parse(localStorage.getItem(DRAFT_KEY)); } catch (e) { /* no usable draft */ }
    const used = data.recipes.flatMap(r => r.photo_ids || []).concat(data.cookbooks.flatMap(RecipeCore.bookPhotos));
    await RecipePhotos.removeExcept(used.concat((draft && draft.model && draft.model.photo_ids) || []));
    window.addEventListener('hashchange', route);
    await route();
    RecipeSync.start({ session: sessionUser, onRemote: refresh, onStatus: () => {
      const line = document.getElementById('syncLine');
      if (line) line.textContent = syncText();
    } });
    window.addEventListener('suite-profile-changed', async () => { await reconcile(); refresh(); });
    reconcile().then(RecipeSocial.start);
  }

  document.addEventListener('DOMContentLoaded', start);

  return { el, button, photo, tagLabels, screens, data, save, go, liveGroups, liveTags, findRecipe, refresh, reconcile, syncText, sessionUser };
})();
