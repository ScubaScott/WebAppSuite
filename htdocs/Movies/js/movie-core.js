// Movies core v1.0: pure rules for movies, watch dates, filtering, sorting, counting and share text. Runs in Node for tests.
// A watch date is 'YYYY-MM-DD', only a year 'YYYY', or '' when unknown. infos is a Map of tmdb_id to TMDB details.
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

  /** True for an allowed watch date that is not in the future. */
  function validDate(value, now) {
    const limit = now || today();
    if (value === '') return true;
    if (/^\d{4}$/.test(value)) return value >= '1900' && value <= limit.slice(0, 4);
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!m || value < '1900' || value > limit) return false;
    const d = new Date(Date.UTC(+m[1], m[2] - 1, +m[3]));
    return d.getUTCMonth() === m[2] - 1 && d.getUTCDate() === +m[3];
  }

  /** A release year from typed text: a number, null when blank, or undefined when it is not a year. */
  function parseYear(text) {
    const t = String(text).trim();
    if (!t) return null;
    return /^\d{4}$/.test(t) && +t >= 1870 && +t <= 2100 ? +t : undefined;
  }

  function dateText(value) {
    if (!value) return 'Date unknown';
    if (value.length === 4) return value;
    const [y, m, d] = value.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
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

  /** A movie already kept that is the same one: the same TMDB entry, else the same title and year when either was typed in. */
  function duplicate(movies, wanted) {
    const same = live(movies);
    return same.find(m => wanted.tmdb_id && m.tmdb_id === wanted.tmdb_id) ||
      same.find(m => !(m.tmdb_id && wanted.tmdb_id) && fold(m.title) === fold(wanted.title) && m.year === wanted.year) || null;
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

  return { emptyMovie, today, validDate, parseYear, dateText, lastWatch, watchYears, counts, castOf, genresOf, genres, find,
    duplicate, titleYear, movieText, listText };
});
