// Movies sync v1.1: keeps the signed-in profile's movies, lists and settings the same on every device through
// api/movies.php. The screens read the device's own copy, so the app works offline; ids of records changed meanwhile wait
// in a "dirty" list. Records sync one by one and the later updated_at wins.
const MovieSync = (function () {
  'use strict';

  const STATE_KEY = 'movies_sync_state';           // { username, cursor, lastSyncedAt }
  const DIRTY_KEY = 'movies_sync_dirty';           // ["store/id", ...]
  const STORES = ['settings', 'lists', 'movies'];
  const PUSH_DELAY_MS = 2000;
  const POLL_MS = 60000;
  const BATCH_RECORDS = 100;
  const BATCH_CHARS = 450000;
  const API = '../api/movies.php';

  let saved = { username: null, cursor: 0, lastSyncedAt: null };
  let status = 'off';                              // off | syncing | idle | error | offline | signed-out
  let message = '';
  let running = null;
  let again = false;
  let timer = null;
  // session(): the signed-in profile. get(store, id), all(store), apply(store, record): the records in memory.
  // onRemote(): records arrived. onSynced(): a sync finished. onStatus(): the state changed.
  let hooks = {};
  let dirtyFallback = [];                          // used when localStorage cannot be written

  /* ---------------------------------------------------- what waits to be sent */

  // Read from localStorage every time, so two open tabs never overwrite each other's waiting changes
  function readDirty() {
    try { return JSON.parse(localStorage.getItem(DIRTY_KEY)) || []; } catch (e) { return dirtyFallback; }
  }

  function writeDirty(list) {
    dirtyFallback = list;
    try { localStorage.setItem(DIRTY_KEY, JSON.stringify(list)); } catch (e) { /* lives for this session */ }
  }

  const mark = keys => writeDirty([...new Set(readDirty().concat(keys))]);
  const unmark = key => writeDirty(readDirty().filter(k => k !== key));

  function persist() {
    try { localStorage.setItem(STATE_KEY, JSON.stringify(saved)); } catch (e) { /* lives for this session */ }
  }

  function setStatus(next, text) {
    status = next;
    message = text || '';
    if (hooks.onStatus) hooks.onStatus();
  }

  function session() {
    const user = hooks.session && hooks.session();
    return user && user.token && user.username === saved.username ? user : null;
  }

  /** The newest copy on this device: in memory, or written by another tab. */
  async function latest(store, id) {
    const stored = await MovieStore.get(store, id);
    const mine = hooks.get(store, id);
    return mine && (!stored || mine.updated_at >= stored.updated_at) ? mine : stored;
  }

  /* ------------------------------------------------------------- server */

  /** Calls an action of the API for the profile being synced; json makes it a POST. Resolves the answer. */
  async function call(action, { query, json } = {}) {
    const user = session();
    if (!user) throw Object.assign(new Error('Sign in to sync.'), { status: 401 });
    const init = { headers: { Authorization: 'Bearer ' + user.token }, cache: 'no-store' };
    let url = API + '?action=' + action + (query ? '&' + query : '');
    if (json) {
      init.method = 'POST';
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(Object.assign({ token: user.token }, json));
    } else {
      url += '&token=' + encodeURIComponent(user.token);
    }
    let res;
    try { res = await fetch(url, init); } catch (e) { throw Object.assign(new Error('You appear to be offline.'), { offline: true }); }
    let data = null;
    try { data = await res.json(); } catch (e) { /* an error page or the host's security check */ }
    if (!res.ok || !data || !data.success) {
      throw Object.assign(new Error((data && data.error) || 'The server did not answer properly (' + res.status + '). Reload and try again.'), { status: res.status, data });
    }
    return data;
  }

  /**
   * Takes a server record unless this device has a newer one; true when it was taken. Nothing may be awaited between
   * comparing and applying, or an edit made at that moment could be lost.
   */
  async function take(store, record) {
    const mine = hooks.get(store, record.id);
    if (mine && mine.updated_at >= record.updated_at) return false;
    hooks.apply(store, record);
    unmark(store + '/' + record.id);
    await MovieStore.put(store, record, { remote: true });
    return true;
  }

  async function pull() {
    let changed = 0;
    for (;;) {
      const page = await call('pull', { query: 'since=' + saved.cursor });
      for (const { store, record } of page.records) {
        if (!STORES.includes(store)) continue;
        if (await take(store, record)) { changed++; continue; }
        // Ours is newer: make sure it is sent
        if (hooks.get(store, record.id).updated_at > record.updated_at) mark([store + '/' + record.id]);
      }
      saved.cursor = page.cursor;
      persist();
      if (!page.hasMore) return changed;
    }
  }

  /** Sends the waiting records in batches; a record stays on the list until the server has answered for it. */
  async function push() {
    const items = [];
    for (const key of readDirty()) {
      const [store, id] = key.split('/');
      const record = STORES.includes(store) ? await latest(store, id) : null;
      if (record && record.updated_at) items.push({ store, record });
      else unmark(key);
    }
    let changed = 0;
    while (items.length) {
      const batch = [];
      let size = 0;
      while (items.length && batch.length < BATCH_RECORDS) {
        size += JSON.stringify(items[0]).length;
        if (batch.length && size > BATCH_CHARS) break;
        batch.push(items.shift());
      }
      const result = await call('push', { json: { records: batch } });
      for (const { store, record } of batch) {
        const now = await latest(store, record.id);
        // Changed again while it was on its way: leave it waiting
        if (!now || now.updated_at === record.updated_at) unmark(store + '/' + record.id);
      }
      for (const { store, record } of result.stale) {
        if (await take(store, record)) changed++;
      }
    }
    return changed;
  }

  async function run() {
    if (!saved.username) return;
    if (!session()) { setStatus('signed-out'); return; }
    setStatus('syncing');
    try {
      let changed = await pull();
      changed += await push();
      saved.lastSyncedAt = new Date().toISOString();
      persist();
      setStatus('idle');
      if (changed && hooks.onRemote) await hooks.onRemote();
      if (hooks.onSynced) hooks.onSynced();
    } catch (err) {
      if (err.status === 401) setStatus('signed-out');
      else setStatus(err.offline ? 'offline' : 'error', err.message);
    }
  }

  /** One sync at a time; a request made during one runs another afterwards. */
  function syncNow() {
    if (running) { again = true; return running; }
    running = (async () => {
      try {
        do { again = false; await run(); } while (again);
      } finally {
        running = null;
      }
    })();
    return running;
  }

  /** Starts (or continues) syncing for a profile. A profile new to this device sends everything on it and takes the server's. */
  async function attach(username) {
    if (running) await running;
    if (saved.username !== username) {
      saved = { username, cursor: 0, lastSyncedAt: null };
      mark(STORES.flatMap(store => hooks.all(store).map(r => store + '/' + r.id)));
      persist();
    }
    return syncNow();
  }

  /** Forgets everything about the profile (before another takes over the device). */
  async function detach() {
    if (running) await running;
    saved = { username: null, cursor: 0, lastSyncedAt: null };
    writeDirty([]);
    persist();
    setStatus('off');
  }

  function start(options) {
    hooks = options;
    try { saved = Object.assign(saved, JSON.parse(localStorage.getItem(STATE_KEY))); } catch (e) { /* first run */ }
    MovieStore.onChange((store, id) => {
      if (!saved.username || !STORES.includes(store)) return;
      mark([store + '/' + id]);
      clearTimeout(timer);
      timer = setTimeout(syncNow, PUSH_DELAY_MS);
    });
    document.addEventListener('visibilitychange', () => { syncNow(); });       // also sends what waits when the app is put away
    window.addEventListener('online', () => syncNow());
    setInterval(() => { if (!document.hidden) syncNow(); }, POLL_MS);
  }

  const state = () => ({ status, message, lastSyncedAt: saved.lastSyncedAt, pending: readDirty().length });

  return { start, attach, detach, syncNow, state, call };
})();
