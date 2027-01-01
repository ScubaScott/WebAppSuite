// Movies add screen v1.0: search TMDB or type a movie in, then say when it was watched, its lists and a note.
// #/add/<list id> starts with that list chosen.
(function () {
  'use strict';
  const { el, button, data, save, go } = MovieApp;
  const SEARCH_DELAY_MS = 400;

  function render(view, listId) {
    const box = el('div', { class: 'stack' });
    let query = '';
    let asked = 0;                       // numbers the searches so a slow answer cannot replace a newer one
    let timer = null;

    /* ------------------------------------------------- finding the movie */

    function drawSearch() {
      const status = el('p', { class: 'muted', role: 'status' });
      const results = el('div', { class: 'results' });
      const input = el('input', { type: 'search', placeholder: 'Movie title', 'aria-label': 'Movie title', value: query, autocomplete: 'off',
        oninput: () => { query = input.value; clearTimeout(timer); timer = setTimeout(search, SEARCH_DELAY_MS); } });

      async function search() {
        const mine = ++asked;
        const q = query.trim();
        if (q.length < 2) { results.textContent = ''; status.textContent = ''; return; }
        status.textContent = 'Searching…';
        try {
          const found = await MovieTmdb.search(q);
          if (mine !== asked) return;
          status.textContent = found.length ? '' : 'No movies found. Check the spelling, or type it in.';
          results.textContent = '';
          results.append(...found.map(m => el('button', { type: 'button', class: 'result', onclick: () => choose(m) },
            MovieApp.poster(m.title, m.poster_path, 'w154'),
            el('span', {}, el('strong', { text: m.title }), el('span', { class: 'muted', text: m.year ? String(m.year) : 'Year unknown' })))));
        } catch (err) {
          if (mine !== asked) return;
          results.textContent = '';
          status.textContent = err.message;
        }
      }

      box.textContent = '';
      box.append(el('h2', { text: 'Add a movie' }));
      if (MovieTmdb.signedIn()) {
        box.append(input, status, results);
        if (query) search(); else input.focus();
      } else {
        box.append(el('div', { class: 'note' }, 'Sign in to search for movies and get cover art, year and actors. ', el('a', { href: '#/settings', text: 'Sign in' })));
      }
      box.append(button('Type it in myself', drawTyped, 'btn--wide'));
    }

    function drawTyped() {
      asked++;                           // ignores a search still on its way
      const fields = MovieApp.typedFields({ title: query, year: null, cast: [] });
      box.textContent = '';
      box.append(el('h2', { text: 'Type a movie in' }), el('section', { class: 'card stack' }, fields.node),
        el('div', { class: 'toolbar' }, button('Next', () => { const v = fields.value(); if (v) choose(v); }, 'btn--primary grow'), button('Back to search', drawSearch)));
    }

    /** picked: { title, year } with tmdb_id and poster_path from a search, or cast when typed in. */
    async function choose(picked) {
      asked++;
      const have = MovieCore.duplicate(data.movies, picked);
      if (!have) { drawForm(picked, null); return; }
      const again = await SuiteDialog.confirm('You already have ' + MovieCore.titleYear(have) + '.\nDo you want to add another time you watched it?',
        { title: 'Already in your movies', confirmLabel: 'Add a watch date' });
      if (again) drawForm(picked, have);
    }

    /* ------------------------------------------------------ the details */

    function drawForm(picked, existing) {
      const date = MovieApp.dateField();
      const when = el('div', {}, el('h3', { text: 'When did you watch it?' }), date.node);
      const listIds = MovieApp.liveLists().some(l => l.id === listId) ? [listId] : [];
      const note = el('textarea', { rows: 3, maxlength: 2000, 'aria-label': 'Note', placeholder: 'Only you see this unless you choose to share it' });
      const details = el('p', { class: 'muted' });
      const segments = el('div', { class: 'segments', role: 'group', 'aria-label': 'Watched or want to watch' });
      let want = false;

      function drawSegments() {
        segments.textContent = '';
        segments.append(...[[false, 'Watched'], [true, 'Want to watch']].map(([v, text]) =>
          button(text, () => { want = v; drawSegments(); }, 'segment', { 'aria-pressed': String(want === v) })));
        when.hidden = want;
      }

      async function done(e) {
        const watched = want ? null : date.value();
        if (!want && watched === null) return;
        e.target.disabled = true;          // a second tap must not save twice
        const watches = want ? [] : [{ id: MovieStore.uuid(), date: watched }];
        let movie;
        if (existing) {
          const now = MovieApp.findMovie(existing.id) || existing;
          movie = Object.assign({}, now, { watches: now.watches.concat(watches), want: false });
        } else {
          movie = Object.assign(MovieCore.emptyMovie(MovieStore.uuid(), MovieStore.now()), { tmdb_id: picked.tmdb_id || null, title: picked.title,
            year: picked.year, cast: picked.cast || [], watches, want, list_ids: listIds, note: note.value.trim() });
        }
        await save('movies', movie);
        go('#/movie/' + movie.id);
        MovieApp.refreshInfos();
      }

      box.textContent = '';
      box.append(
        el('div', { class: 'picked' }, MovieApp.poster(picked.title, picked.poster_path || (existing && (MovieApp.infoOf(existing) || {}).poster_path), 'w154'),
          el('div', {}, el('h2', { text: MovieCore.titleYear(picked) }), details)),
        el('section', { class: 'card stack' }, existing ? '' : segments, when,
          existing ? '' : el('div', {}, el('h3', { text: 'Lists' }), MovieApp.listChips(listIds)),
          existing ? '' : el('div', {}, el('h3', { text: 'Note' }), note)),
        el('div', { class: 'toolbar' }, button('Save', done, 'btn--primary grow'), button('Cancel', drawSearch)));
      drawSegments();
      window.scrollTo(0, 0);
      // The search answer has no actors; they come with the full details
      const showDetails = () => {
        const info = MovieTmdb.infos.get(picked.tmdb_id);
        details.textContent = MovieCore.castOf(picked, info).join(', ');
      };
      showDetails();
      if (picked.tmdb_id) MovieTmdb.ensure([picked.tmdb_id]).then(showDetails);
    }

    view.append(box);
    drawSearch();
    return { leave() { asked++; clearTimeout(timer); } };
  }

  /** Title, year and actors of a movie that is not from TMDB. value() is null while something is wrong. */
  MovieApp.typedFields = function (movie) {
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
  };

  MovieApp.screens.add = { render };
})();
