// Movies app v1.0: shared helpers, the in-memory copy of the records, the hash router and the home screen.
// Screens are registered in MovieApp.screens by add.js, movie.js, lists.js and settings.js. A screen is
// render(container, id) and may return { onInfo(), leave() }: new movie details arrived, and the screen is closing.
const APP_VERSION = '1.0';

const MovieApp = (function () {
  'use strict';

  const screens = {};
  const data = { movies: [], lists: [], settings: { id: 'settings', sort: 'watched', dir: 'desc' } };
  const home = { show: 'watched', year: MovieCore.today().slice(0, 4), listId: '', genre: '', search: '' };
  const SORTS = [['watched', 'Date watched'], ['title', 'Title'], ['release', 'Release year'], ['added', 'Date added']];
  let current = null;                    // what the screen on show returned
  let currentHash = '#/';
  let backTo = '#/';                     // the grid a movie was opened from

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
    kids.flat().forEach(kid => { if (kid !== null && kid !== undefined && kid !== false && kid !== '') node.append(kid); });
    return node;
  }

  function button(label, onclick, cls, extra) {
    return el('button', Object.assign({ type: 'button', class: 'btn ' + (cls || ''), text: label, onclick }, extra));
  }

  function select(label, options, value, onchange) {
    const node = el('select', { 'aria-label': label, onchange: () => onchange(node.value) },
      options.map(([v, text]) => el('option', { value: v, text })));
    node.value = value;
    return node;
  }

  /** A poster picture, or a tile with the title when there is none or it cannot be loaded. */
  function poster(title, path, size) {
    const box = el('div', { class: 'poster' });
    const tile = () => { box.textContent = ''; box.append(el('span', { class: 'poster__title', text: title })); };
    const src = MovieTmdb.posterUrl(path, size);
    if (src) box.append(el('img', { src, alt: '', loading: 'lazy', onerror: tile }));
    else tile();
    return box;
  }

  const infoOf = movie => MovieTmdb.infos.get(movie.tmdb_id);
  const posterOf = (movie, size) => poster(movie.title, (infoOf(movie) || {}).poster_path, size);
  const liveLists = () => data.lists.filter(l => !l.deleted).sort((a, b) => a.name.localeCompare(b.name));
  const findMovie = id => data.movies.find(m => m.id === id && !m.deleted);

  /** Saves a record with a new change time. Memory changes first, so a second edit made meanwhile builds on this one. */
  async function save(store, record) {
    const next = Object.assign({}, record, { updated_at: MovieStore.now() });
    if (store === 'settings') {
      data.settings = next;
    } else {
      const index = data[store].findIndex(r => r.id === next.id);
      if (index < 0) data[store].push(next); else data[store][index] = next;
    }
    await MovieStore.put(store, next);
    return next;
  }

  /** Asks for a name and makes a list; resolves null when cancelled. An existing list with that name is returned instead. */
  async function newList() {
    const name = (await SuiteDialog.prompt('', { title: 'New list', placeholder: 'Such as Family movie night', maxLength: 60, confirmLabel: 'Add list' }) || '').trim();
    if (!name) return null;
    const same = liveLists().find(l => l.name.toLowerCase() === name.toLowerCase());
    return same || save('lists', { id: MovieStore.uuid(), created_at: MovieStore.now(), deleted: false, name });
  }

  /** Chips that switch lists on and off. ids is changed in place; onchange runs after each change. */
  function listChips(ids, onchange) {
    const box = el('div', { class: 'chips' });
    const toggle = async id => {
      const at = ids.indexOf(id);
      if (at < 0) ids.push(id); else ids.splice(at, 1);
      draw();
      if (onchange) await onchange();
    };
    function draw() {
      box.textContent = '';
      box.append(...liveLists().map(l => button(l.name, () => toggle(l.id), 'chip', { 'aria-pressed': String(ids.includes(l.id)) })),
        button('+ New list', async () => {
          const list = await newList();
          if (list && !ids.includes(list.id)) await toggle(list.id);
        }, 'chip'));
    }
    draw();
    return box;
  }

  /** A watch date as exact, year only or unknown. value() is the date, or null when it is not acceptable. */
  function dateField(start) {
    const value = start === undefined ? MovieCore.today() : start;
    const kind = value === '' ? 'none' : value.length === 4 ? 'year' : 'day';
    const day = el('input', { type: 'date', 'aria-label': 'Date watched', max: MovieCore.today(), value: kind === 'day' ? value : MovieCore.today() });
    const year = el('input', { type: 'text', inputmode: 'numeric', maxlength: 4, 'aria-label': 'Year watched',
      value: kind === 'year' ? value : MovieCore.today().slice(0, 4) });
    const error = el('p', { class: 'warn', role: 'alert' });
    const show = k => { day.hidden = k !== 'day'; year.hidden = k !== 'year'; error.textContent = ''; };
    const pick = select('How exact is the date', [['day', 'On this date'], ['year', 'Only the year'], ['none', 'Date unknown']], kind, show);
    show(kind);
    return {
      node: el('div', {}, el('div', { class: 'date-row' }, pick, day, year), error),
      value() {
        const text = pick.value === 'none' ? '' : pick.value === 'year' ? year.value.trim() : day.value;
        const ok = pick.value === 'none' || (text !== '' && MovieCore.validDate(text));
        error.textContent = ok ? '' : pick.value === 'year' ? 'Enter a year, not in the future.' : 'Pick a date, not in the future.';
        return ok ? text : null;
      }
    };
  }

  /** The poster grid used by the home screen and by lists. year limits which watch date is shown. */
  function grid(movies, year) {
    return movies.map(m => {
      const n = m.watches.length;
      const line = n ? MovieCore.dateText(MovieCore.lastWatch(m, year)) + (n > 1 ? ' · ' + n + '×' : '') : 'Want to watch';
      return el('a', { class: 'tile', href: '#/movie/' + m.id },
        posterOf(m), el('strong', { class: 'tile__title', text: MovieCore.titleYear(m) }), el('span', { class: 'muted small', text: line }));
    });
  }

  function go(hash) {
    if (location.hash === hash) route(); else location.hash = hash;
  }

  /** Shows the screen named by the address. Home keeps the suite's Back to Apps link; other screens have Back. */
  function route() {
    if (current && current.leave) current.leave();
    const hash = location.hash || '#/';
    if (hash === '#/' || hash.startsWith('#/list/')) backTo = hash;
    currentHash = hash;
    const [, name = '', id = ''] = hash.split('/');
    const screen = screens[name] || screens[''];
    const isHome = screen === screens[''];
    document.getElementById('appsLink').hidden = !isHome;
    document.getElementById('backBtn').hidden = isHome;
    document.getElementById('gearBtn').hidden = !isHome;
    document.getElementById('gearSpacer').hidden = isHome;
    const view = document.getElementById('view');
    view.textContent = '';
    window.scrollTo(0, 0);
    current = screen.render(view, id) || null;
  }

  function parentOf(hash) {
    const [, name, id] = hash.split('/');
    if (name === 'movie') return backTo;
    if (name === 'add' && id) return '#/list/' + id;
    if (name === 'list') return '#/lists';
    return '#/';
  }

  const back = () => go(parentOf(currentHash));

  /** Fetches details the grid lacks, then lets the screen on show redraw its pictures. */
  async function refreshInfos() {
    const changed = await MovieTmdb.ensure(data.movies.filter(m => !m.deleted).map(m => m.tmdb_id));
    if (changed && current && current.onInfo) current.onInfo();
  }

  /* ------------------------------------------------------------ home screen */

  function renderHome(view) {
    const top = el('div', { class: 'filters' });
    const count = el('p', { class: 'count', role: 'status' });
    const results = el('div', { class: 'grid' });
    const shareBox = el('div', {});
    let shown = [];

    /** What the grid is showing, in words. */
    function heading() {
      const list = liveLists().find(l => l.id === home.listId);
      return [home.show === 'watched' ? 'Movies I watched' + (home.year ? ' in ' + home.year : '') : home.show === 'want' ? 'Movies I want to watch' : 'My movies',
        home.genre, list && list.name].filter(Boolean).join(', ');
    }

    function drawResults() {
      shown = MovieCore.find(data.movies, MovieTmdb.infos, Object.assign({}, home, { sort: data.settings.sort, dir: data.settings.dir }));
      const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
      if (home.show === 'watched') {
        const c = MovieCore.counts(shown, home.year);
        count.textContent = plural(c.movies, 'movie') + ', ' + plural(c.viewings, 'viewing') + (home.year ? ' in ' + home.year : '');
      } else {
        count.textContent = plural(shown.length, 'movie');
      }
      results.textContent = '';
      shareBox.textContent = '';
      if (shown.length) {
        results.append(...grid(shown, home.show === 'watched' ? home.year : ''));
        shareBox.append(button('Share these movies', () => {
          shareBox.textContent = '';
          shareBox.append(MovieShare.card('Share these movies', heading(), notes => MovieCore.listText(heading(), shown, { notes }), shown.some(m => m.note)));
        }));
      } else {
        const filtered = home.search || home.genre || home.listId;
        results.append(el('p', { class: 'empty', text: filtered ? 'No movies match.'
          : home.show === 'want' ? 'Nothing on your want-to-watch list yet.'
            : home.show === 'watched' && home.year ? 'No movies logged for ' + home.year + ' yet.' : 'No movies yet. Add your first one.' }));
      }
    }

    function drawFilters() {
      const set = (key, value) => { home[key] = value; drawFilters(); drawResults(); };
      const years = [...new Set([MovieCore.today().slice(0, 4), ...MovieCore.watchYears(data.movies)])].sort().reverse();
      const genres = MovieCore.genres(data.movies, MovieTmdb.infos);
      const lists = liveLists();
      // A filter whose choice no longer exists is cleared, or it would hide everything
      if (!genres.includes(home.genre)) home.genre = '';
      if (!lists.some(l => l.id === home.listId)) home.listId = '';
      if (home.year && !years.includes(home.year)) home.year = '';
      const saveSort = async fields => { await save('settings', Object.assign({}, data.settings, fields, { deleted: false })); drawFilters(); drawResults(); };
      const down = data.settings.dir === 'desc';
      top.textContent = '';
      top.append(
        el('div', { class: 'segments', role: 'group', 'aria-label': 'Which movies' },
          [['watched', 'Watched'], ['want', 'Want to watch'], ['all', 'All']].map(([v, text]) =>
            button(text, () => set('show', v), 'segment', { 'aria-pressed': String(home.show === v) }))),
        el('div', { class: 'selects' },
          home.show === 'watched' ? select('Year watched', [['', 'Any year'], ...years.map(y => [y, 'Watched in ' + y])], home.year, v => set('year', v)) : '',
          lists.length ? select('List', [['', 'Any list'], ...lists.map(l => [l.id, l.name])], home.listId, v => set('listId', v)) : '',
          genres.length ? select('Genre', [['', 'Any genre'], ...genres.map(g => [g, g])], home.genre, v => set('genre', v)) : '',
          el('div', { class: 'sort' },
            select('Sort by', SORTS, data.settings.sort, v => saveSort({ sort: v, dir: v === 'title' ? 'asc' : 'desc' })),
            button(down ? '↓' : '↑', () => saveSort({ dir: down ? 'asc' : 'desc' }), '', { 'aria-label': down ? 'Descending. Switch to ascending' : 'Ascending. Switch to descending' }))));
    }

    view.append(
      MovieStore.isPersistent() ? '' : el('p', { class: 'note', text: 'This browser is not saving data. Movies will be lost when the page closes.' }),
      el('div', { class: 'toolbar' }, button('+ Add a movie', () => go('#/add'), 'btn--primary grow'), button('Lists', () => go('#/lists'))),
      el('input', { type: 'search', placeholder: 'Search titles, actors and notes', 'aria-label': 'Search my movies', value: home.search,
        oninput: e => { home.search = e.target.value; drawResults(); } }),
      top, count, results, shareBox);
    drawFilters();
    drawResults();
    return { onInfo() { drawFilters(); drawResults(); } };
  }

  screens[''] = { render: renderHome };

  async function start() {
    document.getElementById('version').textContent = 'v' + APP_VERSION;
    document.getElementById('backBtn').addEventListener('click', back);
    document.getElementById('gearBtn').addEventListener('click', () => go('#/settings'));
    await MovieStore.open();
    data.movies = await MovieStore.getAll('movies');
    data.lists = await MovieStore.getAll('lists');
    data.settings = (await MovieStore.get('settings', 'settings')) || data.settings;
    await MovieTmdb.load();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    window.addEventListener('hashchange', route);
    window.addEventListener('pagehide', () => { if (current && current.leave) current.leave(); });
    window.addEventListener('suite-profile-changed', () => {
      if (/^#\/settings/.test(currentHash)) route();
      refreshInfos();
    });
    route();
    refreshInfos();
  }

  document.addEventListener('DOMContentLoaded', start);

  return { el, button, select, poster, posterOf, infoOf, screens, data, save, go, back, liveLists, findMovie, newList, listChips, dateField, grid, refreshInfos };
})();
