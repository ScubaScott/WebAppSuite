// Movies adding v1.3: finding new movies in TMDB, asking before one is added, adding to a list (#/add/<list id>) and
// typing a movie in (#/type, or #/type/<list id>). The main page in app.js uses MovieAdd for its "New movies" part.
const MovieAdd = (function () {
  'use strict';
  const { el, button, data, save, go } = MovieApp;
  const SEARCH_DELAY_MS = 400;
  const last = { query: '', movies: [] };          // the latest answer, so returning to a search does not ask again

  /** Looks a title up after a short pause in typing. show(movies, message) runs at each step. */
  function finder(show) {
    let asked = 0;                       // numbers the searches so a slow answer cannot replace a newer one
    let timer = null;
    const answer = () => show(last.movies, last.movies.length ? '' : 'No movies found. Check the spelling, or type it in.');
    function stop() { asked++; clearTimeout(timer); }
    function search(text) {
      const q = text.trim();
      stop();
      if (q.length < 2 || !MovieTmdb.signedIn()) { show([], ''); return; }
      if (q === last.query) { answer(); return; }
      show([], 'Searching…');
      const mine = asked;
      timer = setTimeout(async () => {
        try {
          const movies = await MovieTmdb.search(q);
          if (mine !== asked) return;
          Object.assign(last, { query: q, movies });
          answer();
        } catch (err) {
          if (mine === asked) show([], err.message);
        }
      }, SEARCH_DELAY_MS);
    }
    return { search, stop };
  }

  /** Search results as rows with a thumbnail. line(movie) adds a few words under the year. */
  function rows(movies, onpick, line) {
    return movies.map(m => el('button', { type: 'button', class: 'result', onclick: () => onpick(m) },
      MovieApp.poster(m.title, m.poster_path, 'w154'),
      el('span', {}, el('strong', { text: m.title }), el('span', { class: 'muted', text: m.year ? String(m.year) : 'Year unknown' }),
        line && line(m) ? el('span', { class: 'small', text: line(m) }) : '')));
  }

  const signInNote = () => (MovieTmdb.signedIn() ? ''
    : el('div', { class: 'note' }, 'Sign in to search for new movies and get cover art, year and actors. ', el('a', { href: '#/settings', text: 'Sign in' })));

  /**
   * Asks, then adds a movie: watched at this moment, or to want to watch. picked has title and year, with tmdb_id from a
   * search or cast when typed in. Resolves the saved movie, or null when the answer was no.
   */
  async function add(picked, { want, listId } = {}) {
    const ok = await SuiteDialog.confirm(MovieCore.titleYear(picked) + (want ? '' : '\nThe watch date is set to now. Tap the movie afterwards to change it or add notes.'),
      { title: want ? 'Add to want to watch?' : 'Add to watched?', confirmLabel: want ? 'Add to want to watch' : 'Add to watched' });
    if (!ok) return null;
    const movie = await save('movies', Object.assign(MovieCore.emptyMovie(MovieStore.uuid(), MovieStore.now()), {
      tmdb_id: picked.tmdb_id || null, title: picked.title, year: picked.year, cast: picked.cast || [], want: !!want,
      watches: want ? [] : [{ id: MovieStore.uuid(), date: MovieCore.thisMinute() }], list_ids: listId ? [listId] : [] }));
    MovieApp.refreshInfos();
    return movie;
  }

  /* ------------------------------------------------------- add to a list */

  function renderForList(view, listId) {
    const list = MovieApp.liveLists().find(l => l.id === listId);
    if (!list) { location.replace('#/lists'); return null; }
    const status = el('p', { class: 'muted', role: 'status' });
    const results = el('div', { class: 'results' });
    const input = el('input', { type: 'search', placeholder: 'Movie title', 'aria-label': 'Movie title', autocomplete: 'off', oninput: search });
    const typeIt = button('Type it in myself', () => go('#/type/' + listId), 'btn--wide');
    let found = [];
    const find = finder((movies, message) => { found = movies; status.textContent = message; draw(); });

    /** The user's own movies that match come first, then new ones. */
    function draw() {
      const q = input.value.trim();
      const mine = q ? MovieCore.findAll(data.movies, MovieTmdb.infos, q, found) : [];
      const fresh = found.filter(m => !MovieCore.duplicate(data.movies, m));
      results.textContent = '';
      results.append(...rows(mine.map(m => ({ record: m, title: m.title, year: m.year, poster_path: (MovieApp.infoOf(m) || {}).poster_path })),
        pickMine, m => (m.record.list_ids.includes(listId) ? 'Already in this list' : 'In my movies')), ...rows(fresh, pickNew));
    }

    async function pickMine({ record }) {
      if (record.list_ids.includes(listId)) { go('#/movie/' + record.id); return; }
      const ok = await SuiteDialog.confirm(MovieCore.titleYear(record), { title: 'Add to ' + list.name + '?', confirmLabel: 'Add to list' });
      if (ok) { await save('movies', Object.assign({}, MovieApp.findMovie(record.id), { list_ids: record.list_ids.concat(listId) })); added(record); }
    }

    async function pickNew(m) { if (await add(m, { listId })) added(m); }

    /** Empties the search, ready for the next movie, and says what was added. */
    function added(m) {
      input.value = '';
      search();
      status.textContent = MovieCore.titleYear(m) + ' was added.';
    }

    function search() {
      find.search(input.value);
    }

    view.append(el('h2', { text: 'Add to ' + list.name }), input, signInNote(), status, results, typeIt);
    input.focus();
    return { onInfo: draw, leave: find.stop };
  }

  /* ------------------------------------------------------------- type in */

  function renderTyped(view, listId) {
    const fields = typedFields({ title: MovieApp.searchText(), year: null, cast: [] });
    view.append(el('h2', { text: 'Type a movie in' }), el('section', { class: 'card stack' }, fields.node),
      button('Add movie', async () => {
        const typed = fields.value();
        if (!typed) return;
        const have = MovieCore.duplicate(data.movies, typed);
        if (have) {
          const open = await SuiteDialog.confirm(MovieCore.titleYear(have), { title: 'You already have this movie', confirmLabel: 'Open it' });
          if (open) location.replace('#/movie/' + have.id);
        } else if (await add(typed, { listId, want: !listId && MovieApp.addingToWant() })) {
          MovieApp.clearSearch();
          MovieApp.back();
        }
      }, 'btn--primary btn--wide'));
  }

  /** Title, year and actors of a movie that is not from TMDB. value() is null while something is wrong. */
  function typedFields(movie) {
    const title = el('input', { 'aria-label': 'Title', maxlength: 200, value: movie.title });
    const year = el('input', { inputmode: 'numeric', maxlength: 4, 'aria-label': 'Release year', value: movie.year || '' });
    const cast = el('input', { 'aria-label': 'Top actors', maxlength: 200, placeholder: 'Separate names with commas', value: movie.cast.join(', ') });
    const error = el('p', { class: 'warn', role: 'alert' });
    return {
      node: el('div', { class: 'stack' }, el('label', {}, 'Title', title), el('label', {}, 'Release year', year), el('label', {}, 'Top actors', cast), error),
      value() {
        const y = MovieCore.parseYear(year.value);
        error.textContent = !title.value.trim() ? 'Enter a title.' : y === undefined ? 'Enter the year as four digits, or leave it empty.' : '';
        return error.textContent ? null
          : { title: title.value.trim(), year: y, cast: cast.value.split(',').map(s => s.trim()).filter(Boolean).slice(0, 3) };
      }
    };
  }

  MovieApp.screens.add = { render: renderForList };
  MovieApp.screens.type = { render: renderTyped };
  return { finder, rows, signInNote, add, typedFields };
})();
