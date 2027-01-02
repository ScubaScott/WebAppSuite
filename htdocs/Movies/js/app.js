// Movies app v1.6: shared helpers, the in-memory copy of the records, the hash router and the main page (my movies, and
// new ones while searching).
// Screens are registered in MovieApp.screens by add.js, movie.js, lists.js and settings.js. A screen is
// render(container, id) and may return { onInfo(), canLeave(), leave() }: new movie details arrived, may the screen close, and it is closing;
// onSocial(): what others share changed.
const APP_VERSION = '1.6';
const OWNER_KEY = 'movies_owner';        // the profile whose movies are on this device

const MovieApp = (function () {
  'use strict';

  const screens = {};
  const defaultSettings = () => ({ id: 'settings', sort: 'watched', dir: 'desc', view: 'tiles' });
  const data = { movies: [], lists: [], settings: defaultSettings() };
  const filter = { show: 'watched', year: MovieCore.today().slice(0, 4), listId: '', genre: '', search: '' };
  const SORTS = [['watched', 'Date watched'], ['title', 'Title'], ['release', 'Release year'], ['added', 'Date added']];
  let current = null;                    // what the screen on show returned
  let currentHash = '#/';
  let backTo = '#/';                     // where Back goes from a movie: the main page, a list or what others share
  let asking = false;                    // a screen is asking whether it may close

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

  /** Puts a record in memory in place of the copy there. */
  function apply(store, record) {
    if (store === 'settings') { data.settings = record; return; }
    const index = data[store].findIndex(r => r.id === record.id);
    if (index < 0) data[store].push(record); else data[store][index] = record;
  }

  /** Saves a record with a new change time. Memory changes first, so a second edit made meanwhile builds on this one. */
  async function save(store, record) {
    const next = Object.assign({}, record, { updated_at: MovieStore.now() });
    apply(store, next);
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

  /** A watch date: date and time (starting at this moment), date, year or unknown. value() is null when not acceptable. */
  function dateField(start) {
    const value = start === undefined ? MovieCore.thisMinute() : start;
    const kind = value === '' ? 'none' : value.length === 4 ? 'year' : value.length === 10 ? 'day' : 'time';
    const now = MovieCore.thisMinute();
    const inputs = {
      time: el('input', { type: 'datetime-local', 'aria-label': 'Date and time watched', value: kind === 'time' ? value : now }),
      day: el('input', { type: 'date', 'aria-label': 'Date watched', value: kind === 'day' || kind === 'time' ? value.slice(0, 10) : now.slice(0, 10) }),
      year: el('input', { type: 'text', inputmode: 'numeric', maxlength: 4, 'aria-label': 'Year watched', value: (value || now).slice(0, 4) })
    };
    const error = el('p', { class: 'warn', role: 'alert' });
    const show = k => { Object.entries(inputs).forEach(([name, input]) => { input.hidden = name !== k; }); error.textContent = ''; };
    const pick = select('How exact is the date', [['time', 'Date and time'], ['day', 'Only the date'], ['year', 'Only the year'], ['none', 'Date unknown']], kind, show);
    show(kind);
    return {
      node: el('div', { class: 'stack' }, pick, Object.values(inputs), error),
      value() {
        const text = pick.value === 'none' ? '' : inputs[pick.value].value.trim();
        const ok = pick.value === 'none' || (text !== '' && MovieCore.validDate(text));
        error.textContent = ok ? '' : pick.value === 'year' ? 'Enter a year, not in the future.' : 'Pick a date, not in the future.';
        return ok ? text : null;
      }
    };
  }

  /** Fills box with movies as poster tiles or as rows with a thumbnail. year limits which watch date is shown. */
  function drawMovies(box, movies, year, emptyText) {
    const rows = data.settings.view === 'list';
    box.className = rows ? 'results' : 'grid';
    box.textContent = '';
    if (!movies.length) box.append(el('p', { class: 'empty', text: emptyText }));
    box.append(...movies.map(m => {
      const n = m.watches.length;
      const line = n ? MovieCore.dateText(MovieCore.lastWatch(m, year), true) + (n > 1 ? ' · ' + n + '×' : '') : 'Want to watch';
      const link = { class: rows ? 'movie result' : 'movie tile', href: '#/movie/' + m.id };
      const title = el('strong', { class: 'movie__title', text: MovieCore.titleYear(m) });
      const when = el('span', { class: 'muted small', text: line });
      return rows ? el('a', link, posterOf(m, 'w154'), el('span', {}, title, el('span', { class: 'small', text: MovieCore.castOf(m, infoOf(m)).join(', ') }), when))
        : el('a', link, posterOf(m), title, when);
    }));
  }

  /** The switch between tiles and rows, remembered for every screen. redraw runs after a change. */
  function viewSwitch(redraw) {
    const box = el('div', { class: 'segments view-switch', role: 'group', 'aria-label': 'Show movies as' });
    function draw() {
      const now = data.settings.view === 'list' ? 'list' : 'tiles';
      box.textContent = '';
      box.append(...[['tiles', '▦ Tiles'], ['list', '☰ List']].map(([v, text]) => button(text, async () => {
        await save('settings', Object.assign({}, data.settings, { view: v, deleted: false }));
        draw();
        redraw();
      }, 'segment', { 'aria-pressed': String(now === v) })));
    }
    draw();
    return box;
  }

  const storageNote = () => (MovieStore.isPersistent() ? ''
    : el('p', { class: 'note', text: 'This browser is not saving data. Movies will be lost when the page closes.' }));

  function go(hash) {
    if (location.hash === hash) route(); else location.hash = hash;
  }

  /** Shows the screen named by the address. The main page keeps the suite's Back to Apps link; other screens have Back. */
  async function route() {
    const hash = location.hash || '#/';
    if (current && current.canLeave && hash !== currentHash) {
      history.replaceState(null, '', currentHash);
      if (asking) return;
      asking = true;
      const ok = await current.canLeave();
      asking = false;
      if (!ok) return;
      history.replaceState(null, '', hash);
    }
    if (current && current.leave) current.leave();
    currentHash = hash;
    const [, name = '', id = ''] = hash.split('/');
    if (name === '' || name === 'list' || name === 'shared' || name === 'inbox') backTo = hash;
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
    if (name === 'type' && id) return '#/add/' + id;
    if (name === 'add' && id) return '#/list/' + id;
    if (name === 'list' || name === 'shared') return '#/lists';
    return '#/';
  }

  // Replaces the screen being left, so the phone's back button does not reopen it
  const back = () => location.replace(parentOf(currentHash));

  /** Fetches details the grid lacks, then lets the screen on show redraw its pictures. */
  async function refreshInfos() {
    const changed = await MovieTmdb.ensure(data.movies.filter(m => !m.deleted).map(m => m.tmdb_id));
    if (changed && current && current.onInfo) current.onInfo();
  }

  /* -------------------------------------------------------- account and sync */

  const sessionUser = () => (typeof SuiteProfile !== 'undefined' ? SuiteProfile.getUser() : null);
  let onHold = false;                    // the signed-in profile was not allowed to replace this device's movies
  let reconciling = null;

  // Saved settings only; the defaults have no change time and never count as newer
  const inMemory = {
    all: store => (store === 'settings' ? [data.settings].filter(s => s.updated_at) : data[store]),
    get: (store, id) => inMemory.all(store).find(r => r.id === id)
  };

  /** Shows records that arrived. A form being filled in, or a search being typed, is left alone. */
  async function showRemote() {
    const extra = MovieCore.mergeDuplicates(data.movies, data.lists);
    for (const list of extra.lists) await save('lists', list);
    for (const movie of extra.movies) await save('movies', movie);
    if (/^#\/lists?(\/|$)/.test(currentHash)) route();
    else if (!currentHash.startsWith('#/movie/') && current && current.onInfo) current.onInfo();
    refreshInfos();
  }

  /** What others share has changed: the screens that show it redraw. */
  function socialChanged() {
    if (currentHash === '#/lists') route();
    else if (current && current.onSocial) current.onSocial();
  }

  /**
   * Makes this device and the signed-in profile agree. Movies of a different profile are only removed after asking;
   * movies added while nobody was signed in join the profile that signs in.
   */
  function reconcile() {
    if (reconciling) return reconciling;
    reconciling = (async () => {
      const user = sessionUser();
      if (!user || !user.token) { onHold = false; MovieSync.syncNow(); MovieSocial.refresh(); return; }
      let owner = null;
      try { owner = localStorage.getItem(OWNER_KEY); } catch (e) { /* nothing is remembered */ }
      if (owner && owner !== user.username) {
        const pending = MovieSync.state().pending;
        const ok = await SuiteDialog.confirm('This device holds movies for "' + owner + '".\nSigning in as "' + user.username +
          '" removes them from this device. ' + (pending ? pending + (pending === 1 ? ' change has' : ' changes have') + ' not reached the server and will be lost.'
            : 'They stay on the server for "' + owner + '".'),
          { title: 'Replace the movies on this device?', confirmLabel: 'Remove and continue', danger: true, defaultCancel: true });
        if (!ok) { onHold = true; showSyncState(); return; }
        await MovieSync.detach();
        await MovieStore.clearAll();
        MovieSocial.forget();
        Object.assign(data, { movies: [], lists: [], settings: defaultSettings() });
        clearSearch();
        go('#/');
      }
      onHold = false;
      try { localStorage.setItem(OWNER_KEY, user.username); } catch (e) { /* asked again next time */ }
      MovieSync.attach(user.username);       // not waited for, so another sign-in meanwhile is not held up
    })().finally(() => { reconciling = null; });
    return reconciling;
  }

  /** One line saying where sync stands. */
  function syncText() {
    const user = sessionUser();
    const s = MovieSync.state();
    const waiting = s.pending ? ' ' + s.pending + (s.pending === 1 ? ' change is' : ' changes are') + ' waiting to be sent.' : '';
    if (!user || !user.token) return 'Not signed in: changes stay on this device.' + waiting;
    if (onHold) return 'Sync is paused: this device holds another profile\'s movies.';
    if (s.status === 'syncing') return 'Syncing…';
    if (s.status === 'offline') return 'Offline.' + waiting;
    if (s.status === 'error') return 'Could not sync: ' + s.message + waiting;
    if (s.status === 'signed-out') return 'Sign in again to keep syncing.' + waiting;
    return 'Up to date' + (s.lastSyncedAt ? ' (' + new Date(s.lastSyncedAt).toLocaleString() + ')' : '') + '.' + waiting;
  }

  /** Updates the sync line in Settings, and the main page's warning, which appears only when something needs attention. */
  function showSyncState() {
    const line = document.getElementById('syncLine');
    if (line) line.textContent = syncText();
    const warning = document.getElementById('syncWarning');
    if (!warning) return;
    const user = sessionUser();
    const status = MovieSync.state().status;
    // While a sync runs the last warning stays, so it does not flicker
    if (status !== 'syncing') warning.textContent = onHold || status === 'error' || (user && user.token && status === 'signed-out') ? syncText() : '';
  }

  /* -------------------------------------------------------------- main page */

  const searchText = () => filter.search.trim();

  /** Empties the search and any filter that could hide a movie just added, and shows the tab it went to. */
  function clearSearch(movie) {
    if (movie && filter.show !== 'all') filter.show = movie.want ? 'want' : 'watched';
    Object.assign(filter, { search: '', listId: '', genre: '', year: filter.year && MovieCore.today().slice(0, 4) });
  }

  function renderMovies(view) {
    const top = el('div', { class: 'filters' });
    const count = el('p', { class: 'count', role: 'status' });
    const results = el('div', {});
    const shareBox = el('div', {});
    const bannerBox = el('div', {});
    const drawBanner = () => bannerBox.replaceChildren(...[MovieSocial.banner()].filter(Boolean));
    const status = el('p', { class: 'muted', role: 'status' });
    const fresh = el('div', { class: 'results' });
    const freshBox = el('section', { class: 'stack' }, el('h3', { text: 'New movies' }), MovieAdd.signInNote(), status, fresh,
      button('Type it in myself', () => go('#/type'), 'btn--wide'));
    let shown = [];
    let found = [];                      // what TMDB has for the typed text
    const finder = MovieAdd.finder((movies, message) => { found = movies; status.textContent = message; drawResults(); });

    async function pick(found) {
      const movie = await MovieAdd.add(found);
      if (!movie) return;
      clearSearch(movie);
      input.value = '';
      drawFilters();
      finder.search('');
      window.scrollTo(0, 0);
    }

    /** While something is typed: every movie of the user's that matches, then new ones below. The filters do not apply. */
    function drawSearch() {
      const mine = MovieCore.findAll(data.movies, MovieTmdb.infos, searchText(), found);
      count.textContent = 'My movies (' + mine.length + ')';
      drawMovies(results, mine, '', 'None of your movies match.');
      fresh.textContent = '';
      fresh.append(...MovieAdd.rows(found.filter(m => !MovieCore.duplicate(data.movies, m)), pick));
      shareBox.textContent = '';
    }

    /** What the grid is showing, in words. */
    function heading() {
      const list = liveLists().find(l => l.id === filter.listId);
      return [filter.show === 'watched' ? 'Movies I watched' + (filter.year ? ' in ' + filter.year : '') : filter.show === 'want' ? 'Movies I want to watch' : 'My movies',
        filter.genre, list && list.name].filter(Boolean).join(', ');
    }

    function drawResults() {
      const searching = searchText() !== '';
      top.hidden = searching;
      freshBox.hidden = !searching;
      if (searching) { drawSearch(); return; }
      fresh.textContent = '';
      shown = MovieCore.find(data.movies, MovieTmdb.infos, Object.assign({}, filter, { search: '', sort: data.settings.sort, dir: data.settings.dir }));
      const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
      if (filter.show === 'watched') {
        const c = MovieCore.counts(shown, filter.year);
        count.textContent = plural(c.movies, 'movie') + ', ' + plural(c.viewings, 'viewing') + (filter.year ? ' in ' + filter.year : '');
      } else {
        count.textContent = plural(shown.length, 'movie');
      }
      const filtered = filter.genre || filter.listId;
      drawMovies(results, shown, filter.show === 'watched' ? filter.year : '', filtered ? 'No movies match.'
        : filter.show === 'want' ? 'Nothing on your want-to-watch list yet.'
          : filter.show === 'watched' && filter.year ? 'No movies logged for ' + filter.year + ' yet. Type a title above to add one.' : 'No movies yet. Type a title above to add your first one.');
      shareBox.textContent = '';
      if (shown.length) {
        shareBox.append(button('Share these movies', () => {
          shareBox.textContent = '';
          shareBox.append(MovieShare.card('Share these movies', heading(), notes => MovieCore.listText(heading(), shown, { notes }), shown.some(m => m.note)));
        }));
      }
    }

    function drawFilters() {
      const set = (key, value) => { filter[key] = value; drawFilters(); drawResults(); };
      const years = [...new Set([MovieCore.today().slice(0, 4), ...MovieCore.watchYears(data.movies)])].sort().reverse();
      const genres = MovieCore.genres(data.movies, MovieTmdb.infos);
      const lists = liveLists();
      // A filter whose choice no longer exists is cleared, or it would hide everything
      if (!genres.includes(filter.genre)) filter.genre = '';
      if (!lists.some(l => l.id === filter.listId)) filter.listId = '';
      if (filter.year && !years.includes(filter.year)) filter.year = '';
      const saveSort = async fields => { await save('settings', Object.assign({}, data.settings, fields, { deleted: false })); drawFilters(); drawResults(); };
      const down = data.settings.dir === 'desc';
      top.textContent = '';
      top.append(
        el('div', { class: 'segments', role: 'group', 'aria-label': 'Which movies' },
          [['watched', 'Watched'], ['want', 'Want to watch'], ['all', 'All']].map(([v, text]) =>
            button(text, () => set('show', v), 'segment', { 'aria-pressed': String(filter.show === v) }))),
        el('div', { class: 'selects' },
          filter.show === 'watched' ? select('Year watched', [['', 'Any year'], ...years.map(y => [y, 'Watched in ' + y])], filter.year, v => set('year', v)) : '',
          lists.length ? select('List', [['', 'Any list'], ...lists.map(l => [l.id, l.name])], filter.listId, v => set('listId', v)) : '',
          genres.length ? select('Genre', [['', 'Any genre'], ...genres.map(g => [g, g])], filter.genre, v => set('genre', v)) : '',
          el('div', { class: 'sort' },
            select('Sort by', SORTS, data.settings.sort, v => saveSort({ sort: v, dir: v === 'title' ? 'asc' : 'desc' })),
            button(down ? '↓' : '↑', () => saveSort({ dir: down ? 'asc' : 'desc' }), '', { 'aria-label': down ? 'Descending. Switch to ascending' : 'Ascending. Switch to descending' }))));
    }

    const switchBox = el('div', {}, viewSwitch(drawResults));
    const input = el('input', { type: 'search', placeholder: 'Search my movies or add new', 'aria-label': 'Search my movies or find new ones',
      value: filter.search, autocomplete: 'off', oninput: () => { filter.search = input.value; finder.search(filter.search); } });
    view.append(
      storageNote(), el('p', { class: 'note', id: 'syncWarning' }), bannerBox,
      el('div', { class: 'row' }, input, button('Lists', () => go('#/lists'))),
      top, el('div', { class: 'row' }, el('div', { class: 'grow' }, count), switchBox), results, freshBox, shareBox);
    drawFilters();
    drawBanner();
    finder.search(filter.search);
    showSyncState();
    return { onInfo() { switchBox.replaceChildren(viewSwitch(drawResults)); drawFilters(); drawResults(); }, onSocial: drawBanner, leave: finder.stop };
  }

  screens[''] = { render: renderMovies };

  async function start() {
    document.getElementById('version').textContent = 'v' + APP_VERSION;
    document.getElementById('backBtn').addEventListener('click', back);
    document.getElementById('gearBtn').addEventListener('click', () => go('#/settings'));
    await MovieStore.open();
    data.movies = await MovieStore.getAll('movies');
    data.lists = await MovieStore.getAll('lists');
    data.settings = (await MovieStore.get('settings', 'settings')) || data.settings;
    await MovieTmdb.load();
    await MovieSocial.load();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    window.addEventListener('hashchange', route);
    window.addEventListener('pagehide', () => { if (current && current.leave) current.leave(); });
    window.addEventListener('suite-profile-changed', () => {
      if (/^#\/settings/.test(currentHash)) route();
      reconcile();
      refreshInfos();
    });
    await route();
    MovieSync.start({ session: sessionUser, get: inMemory.get, all: inMemory.all, apply, onRemote: showRemote, onSynced: () => { MovieSocial.refresh(false); }, onStatus: showSyncState });
    reconcile();
    refreshInfos();
  }

  document.addEventListener('DOMContentLoaded', start);

  return { el, button, select, poster, posterOf, infoOf, screens, data, save, go, back, liveLists, findMovie, newList, listChips, dateField, drawMovies, viewSwitch, searchText, clearSearch, refreshInfos, sessionUser, reconcile, syncText, socialChanged };
})();
