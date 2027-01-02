// Movies shared link page v1.0: shows one list, read-only, to whoever holds its link. Needs no sign-in.
(function () {
  'use strict';
  const APP_VERSION = '1.0';
  const IMAGES = 'https://image.tmdb.org/t/p/w154';
  document.getElementById('version').textContent = 'v' + APP_VERSION;
  const view = document.getElementById('view');
  const token = new URLSearchParams(location.search).get('t') || '';

  /** An element with a class and text, holding the given children. */
  function node(tag, cls, text, ...kids) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    n.append(...kids.filter(Boolean));
    return n;
  }

  function poster(movie) {
    const box = node('div', 'poster');
    const tile = () => box.replaceChildren(node('span', 'poster__title', movie.title));
    if (!movie.poster_path) { tile(); return box; }
    const img = node('img');
    img.alt = '';
    img.loading = 'lazy';
    img.onerror = tile;
    img.src = IMAGES + movie.poster_path;
    box.append(img);
    return box;
  }

  const row = m => node('div', 'result result--plain', '', poster(m), node('span', '', '',
    node('strong', '', m.title + (m.year ? ' (' + m.year + ')' : '')),
    m.cast.length ? node('span', 'small', m.cast.join(', ')) : null,
    node('span', 'muted small', m.watched ? 'Watched' : 'Want to watch'),
    m.note ? node('span', 'small pre', '“' + m.note + '”') : null));

  function credit() {
    const logo = node('img');
    logo.src = 'media/tmdb.svg';
    logo.alt = 'TMDB';
    return node('section', 'card stack', '', node('div', 'tmdb', '', logo),
      node('p', 'muted small', 'This application uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.'));
  }

  async function load() {
    try {
      const res = await fetch('../api/movies-public.php?t=' + encodeURIComponent(token), { cache: 'no-store' });
      const body = await res.json();
      if (!body.success) throw new Error(body.error);
      document.title = body.name;
      view.replaceChildren(node('h2', '', body.name), node('p', 'count', body.movies.length + (body.movies.length === 1 ? ' movie' : ' movies')),
        node('div', 'results', '', ...body.movies.map(row)), credit());
    } catch (e) {
      view.replaceChildren(node('p', 'empty', e instanceof SyntaxError || e instanceof TypeError ? 'The list could not be loaded. Reload the page.' : e.message));
    }
  }

  load();
})();
