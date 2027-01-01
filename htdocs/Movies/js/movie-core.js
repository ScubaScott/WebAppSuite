// Movies core v1.3: pure rules for movies, watch dates, filtering, sorting, counting and share text. Runs in Node for tests.
// A watch date is 'YYYY-MM-DDTHH:MM' (local time), 'YYYY-MM-DD', only a year 'YYYY', or '' when unknown. infos is a Map of tmdb_id to TMDB details.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MovieCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function emptyMovie(id, now) {
    return { id, created_at: now, updated_at: now, deleted: false, tmdb_id: null, title: '', year: null, cast: [],
      watches: [], want: false, list_ids: [], note: '' };
  }

  /** Today on this device's calendar. */
  function today(date) {
    const d = date || new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  /** This moment on this device's clock, to the minute. */
  function thisMinute(date) {
    const d = date || new Date();
    return today(d) + 'T' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  /** True for an allowed watch date that is not in the future. */
  function validDate(value, now) {
    const limit = now || thisMinute();
    if (value === '') return true;
    if (/^\d{4}$/.test(value)) return value >= '1900' && value <= limit.slice(0, 4);
    const m = /^(\d{4})-(\d{2})-(\d{2})(T([01]\d|2[0-3]):[0-5]\d)?$/.exec(value);
    if (!m || value < '1900' || value > limit.slice(0, value.length)) return false;
    const d = new Date(Date.UTC(+m[1], m[2] - 1, +m[3]));
    return d.getUTCMonth() === m[2] - 1 && d.getUTCDate() === +m[3];
  }

  /** A release year from typed text: a number, null when blank, or undefined when it is not a year. */
  function parseYear(text) {
    const t = String(text).trim();
    if (!t) return null;
    return /^\d{4}$/.test(t) && +t >= 1870 && +t <= 2100 ? +t : undefined;
  }

  /** A watch date in words. The time is left out when dayOnly is true. */
  function dateText(value, dayOnly) {
    if (!value) return 'Date unknown';
    if (value.length === 4) return value;
    const [y, m, d] = value.slice(0, 10).split('-').map(Number);
    const day = { year: 'numeric', month: 'short', day: 'numeric' };
    if (value.length === 10 || dayOnly) return new Date(y, m - 1, d).toLocaleDateString(undefined, day);
    return new Date(y, m - 1, d, +value.slice(11, 13), +value.slice(14)).toLocaleString(undefined, Object.assign({ hour: 'numeric', minute: '2-digit' }, day));
  }

  const live = movies => movies.filter(m => !m.deleted);
  const inYear = (movie, year) => movie.watches.filter(w => !year || w.date.slice(0, 4) === String(year));

  /** The latest known watch date, within a year when one is given; '' when there is none. */
  function lastWatch(movie, year) {
    return inYear(movie, year).reduce((best, w) => (w.date > best ? w.date : best), '');
  }

  /** Years with at least one watch, newest first. */
  function watchYears(movies) {
    const years = new Set(live(movies).flatMap(m => m.watches.map(w => w.date.slice(0, 4))).filter(Boolean));
    return [...years].sort().reverse();
  }

  /** How many movies were watched and how many times, in a year or (without one) ever. */
  function counts(movies, year) {
    const per = live(movies).map(m => inYear(m, year).length).filter(Boolean);
    return { movies: per.length, viewings: per.reduce((a, b) => a + b, 0) };
  }

  const castOf = (movie, info) => (info && info.cast && info.cast.length ? info.cast : movie.cast || []);
  const genresOf = info => (info && info.genres) || [];
  const fold = text => String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const sortTitle = title => fold(title).replace(/^(the|an|a)\s+(?=\S)/, '');

  function genres(movies, infos) {
    return [...new Set(live(movies).flatMap(m => genresOf(infos.get(m.tmdb_id))))].sort();
  }

  const SORT_KEYS = {
    watched: (m, year) => lastWatch(m, year),
    title: m => sortTitle(m.title),
    release: m => (m.year ? String(m.year) : ''),
    added: m => m.created_at
  };

  /**
   * The movies to show. opts: show ('watched', 'want', 'all'), year (watched only), listId, genre, search,
   * sort (a SORT_KEYS name), dir ('asc' or 'desc'). A movie without the sorted value comes last in either direction.
   */
  function find(movies, infos, opts) {
    const o = Object.assign({ show: 'all', sort: 'title', dir: 'asc' }, opts);
    const year = o.show === 'watched' ? o.year : '';
    const words = fold(o.search || '').split(/\s+/).filter(Boolean);
    const key = SORT_KEYS[o.sort] || SORT_KEYS.title;
    const sign = o.dir === 'desc' ? -1 : 1;
    return live(movies).filter(m => {
      const info = infos.get(m.tmdb_id);
      if (o.show === 'watched' && !inYear(m, year).length) return false;
      if (o.show === 'want' && !m.want) return false;
      if (o.listId && !m.list_ids.includes(o.listId)) return false;
      if (o.genre && !genresOf(info).includes(o.genre)) return false;
      const text = fold([m.title, m.note, ...castOf(m, info)].join(' '));
      return words.every(w => text.includes(w));
    }).map(m => [key(m, year), m]).sort(([a, x], [b, y]) => {
      if (!a !== !b) return a ? -1 : 1;
      return sign * a.localeCompare(b) || sortTitle(x.title).localeCompare(sortTitle(y.title));
    }).map(pair => pair[1]);
  }

  /**
   * The user's movies that match typed text, whatever else is filtered, A to Z. Ones that TMDB found for the same text
   * are included too, so a movie it knows by another spelling is not missed.
   */
  function findAll(movies, infos, search, found) {
    const hits = new Set(find(movies, infos, { search }));
    found.forEach(f => { const have = duplicate(movies, f); if (have) hits.add(have); });
    return find([...hits], infos, {});
  }

  /** A movie already kept that is the same one: the same TMDB entry, else the same title and year when either was typed in. */
  function duplicate(movies, wanted) {
    const same = live(movies);
    return same.find(m => wanted.tmdb_id && m.tmdb_id === wanted.tmdb_id) ||
      same.find(m => !(m.tmdb_id && wanted.tmdb_id) && fold(m.title) === fold(wanted.title) && m.year === wanted.year) || null;
  }

  const byAge = (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);

  /**
   * Joins the same TMDB movie, or the same list name, added on two devices before they synced. The older record stays
   * and the other is marked deleted. Every device works out the same answer.
   *
   * @returns {{ movies: Object[], lists: Object[] }} copies of the records that change
   */
  function mergeDuplicates(movies, lists) {
    const changedMovies = new Map();
    const changedLists = new Map();
    const keptList = new Map();          // name -> list
    const renamed = new Map();           // id of a dropped list -> id of the one that stays
    live(lists).sort(byAge).forEach(l => {
      const name = fold(l.name.trim());
      if (!keptList.has(name)) { keptList.set(name, l); return; }
      renamed.set(l.id, keptList.get(name).id);
      changedLists.set(l.id, Object.assign({}, l, { deleted: true }));
    });
    const keptMovie = new Map();         // tmdb_id -> movie
    live(movies).sort(byAge).forEach(m => {
      let now = m;
      if (m.list_ids.some(id => renamed.has(id))) {
        now = Object.assign({}, m, { list_ids: [...new Set(m.list_ids.map(id => renamed.get(id) || id))] });
        changedMovies.set(m.id, now);
      }
      if (!now.tmdb_id) return;
      const first = keptMovie.get(now.tmdb_id);
      if (!first) { keptMovie.set(now.tmdb_id, now); return; }
      const both = [first, now];
      const seen = new Set();
      const watches = both.flatMap(x => x.watches).filter(w => !seen.has(w.id) && seen.add(w.id));
      const notes = both.map(x => x.note).filter(Boolean);
      const joined = Object.assign({}, first, {
        watches,
        // "Want to watch" on a movie never watched ends once the other copy was watched
        want: both.filter(x => !watches.length || x.watches.length).some(x => x.want),
        list_ids: [...new Set(both.flatMap(x => x.list_ids))],
        note: notes.length === 2 && !notes[0].includes(notes[1]) ? notes.join('\n') : notes[0] || ''
      });
      keptMovie.set(now.tmdb_id, joined);
      changedMovies.set(first.id, joined);
      changedMovies.set(now.id, Object.assign({}, now, { deleted: true }));
    });
    return { movies: [...changedMovies.values()], lists: [...changedLists.values()] };
  }

  const titleYear = m => m.title + (m.year ? ' (' + m.year + ')' : '');

  /** One movie as a message. Notes are only included when opts.notes is true. */
  function movieText(movie, info, opts) {
    const cast = castOf(movie, info);
    return [titleYear(movie), cast.length ? 'With ' + cast.join(', ') : '',
      opts && opts.notes && movie.note ? 'My note: ' + movie.note : '',
      movie.tmdb_id ? 'https://www.themoviedb.org/movie/' + movie.tmdb_id : ''].filter(Boolean).join('\n');
  }

  /** Several movies as a message, numbered in the order given. */
  function listText(title, movies, opts) {
    return [title, ''].concat(movies.map((m, i) => (i + 1) + '. ' + titleYear(m) +
      (opts && opts.notes && m.note ? '\n   ' + m.note.replace(/\n/g, '\n   ') : ''))).join('\n');
  }

  return { emptyMovie, today, thisMinute, validDate, parseYear, dateText, lastWatch, watchYears, counts, castOf, genresOf, genres, find, findAll,
    duplicate, mergeDuplicates, titleYear, movieText, listText };
});
