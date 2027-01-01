// Movies lookup v1.0: searches TMDB through api/movies-tmdb.php and keeps movie details in the store "info".
// Details are fetched again after REFRESH_DAYS and never kept past KEEP_DAYS (TMDB allows six months at most).
const MovieTmdb = (function () {
  'use strict';

  const API = '../api/movies-tmdb.php';
  const IMAGES = 'https://image.tmdb.org/t/p/';
  const DAY = 86400;
  const REFRESH_DAYS = 150;
  const KEEP_DAYS = 180;
  const BATCH = 20;
  const infos = new Map();             // tmdb_id -> details; { gone: true } when TMDB no longer has the movie
  let running = Promise.resolve();

  const age = info => (Date.now() / 1000 - info.fetched_at) / DAY;
  const user = () => (typeof SuiteProfile !== 'undefined' ? SuiteProfile.getUser() : null);
  const signedIn = () => !!(user() && user().token);

  /** Reads the saved details, dropping any that are too old to keep. */
  async function load() {
    for (const rec of await MovieStore.getAll('info')) {
      if (age(rec) > KEEP_DAYS) await MovieStore.remove('info', rec.id);
      else infos.set(rec.id, rec);
    }
  }

  async function call(action, params) {
    if (!signedIn()) throw new Error('Sign in under the gear to search for movies.');
    const token = user().token;
    const query = new URLSearchParams(Object.assign({ action, token }, params));
    let res;
    try {
      res = await fetch(API + '?' + query, { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store' });
    } catch (e) {
      throw new Error('You appear to be offline. You can still type the movie in.');
    }
    let body = null;
    try { body = await res.json(); } catch (e) { /* an error page or the host's security check */ }
    if (!body || !body.success) throw new Error((body && body.error) || 'The server did not answer properly. Reload and try again.');
    return body;
  }

  const search = async q => (await call('search', { q })).results;

  async function fetchInfos(ids) {
    const due = [...new Set(ids)].filter(id => id && (!infos.has(id) || age(infos.get(id)) > REFRESH_DAYS));
    let changed = false;
    for (let i = 0; i < due.length; i += BATCH) {
      const page = await call('info', { ids: due.slice(i, i + BATCH).join(',') });
      const fresh = page.movies.concat(page.missing.map(id => ({ tmdb_id: id, gone: true, fetched_at: Math.floor(Date.now() / 1000) })));
      for (const info of fresh) {
        const rec = Object.assign({ id: info.tmdb_id }, info);
        infos.set(rec.id, rec);
        await MovieStore.put('info', rec, { remote: true });
        changed = true;
      }
    }
    return changed;
  }

  /** Gets missing or old details, one request at a time. Resolves true when something new arrived; never rejects. */
  function ensure(ids) {
    if (!signedIn()) return Promise.resolve(false);
    running = running.then(() => fetchInfos(ids)).catch(() => false);
    return running;
  }

  const posterUrl = (path, size) => (path ? IMAGES + (size || 'w342') + path : '');

  return { infos, load, search, ensure, posterUrl, signedIn };
})();
