// Recipes sync v1.2: keeps the signed-in profile's recipes, tags and settings the same on every device through
// api/recipes.php, then their photos. The device copy stays the one the screens read, so the app works offline;
// changes made meanwhile wait in a "dirty" list. Records sync one by one and the later updated_at wins.
const RecipeSync = (function () {
  'use strict';

  const STATE_KEY = 'recipes_sync_state';
  const STORES = ['settings', 'tag_groups', 'tags', 'recipes', 'cookbooks'];
  const SCHEMA = 2;                  // raised when a record type is added, so earlier pulls are read again
  const PUSH_DELAY_MS = 2000;
  const POLL_MS = 60000;
  const BATCH_RECORDS = 100;
  const BATCH_CHARS = 450000;
  const API = '../api/recipes.php';

  let saved = { username: null, cursor: 0, dirty: {}, lastSyncedAt: null };
  let status = 'off';                 // off | syncing | idle | error | signed-out
  let message = '';
  let photoMessage = '';
  let photosDue = true;               // photos are compared at start and after any record moved
  let running = null;
  let again = false;
  let timer = null;
  let hooks = {};                     // { session(), onRemote(), onStatus() }
  const fetching = new Map();         // full photos being downloaded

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

  /** Calls the API; resolves with the Response once it is known to have worked. */
  async function call(action, { query, json, form } = {}) {
    const user = session();
    if (!user) throw Object.assign(new Error('Sign in to sync.'), { status: 401 });
    let url = API + '?action=' + action + (query ? '&' + query : '');
    const init = { headers: { Authorization: 'Bearer ' + user.token }, cache: 'no-store' };
    if (json) {
      init.method = 'POST';
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(Object.assign({ token: user.token }, json));
    } else if (form) {
      init.method = 'POST';
      form.append('token', user.token);
      init.body = form;
    } else {
      url += '&token=' + encodeURIComponent(user.token);
    }
    let res;
    try { res = await fetch(url, init); } catch (e) { throw new Error('You appear to be offline.'); }
    if (res.ok && (res.headers.get('content-type') || '').startsWith('image/jpeg')) return res;
    let data = null;
    try { data = await res.json(); } catch (e) { /* an error page or the host's security check */ }
    if (!res.ok || !data || !data.success) {
      throw Object.assign(new Error((data && data.error) || 'The server did not answer properly (' + res.status + '). Reload and try again.'),
        { status: res.status, data });
    }
    return data;
  }

  async function pull() {
    let changed = 0;
    for (;;) {
      const page = await call('pull', { query: 'since=' + saved.cursor });
      for (const { store, record } of page.records) {
        if (!STORES.includes(store)) continue;
        const mine = await RecipeStore.get(store, record.id);
        const dirty = saved.dirty[store] || (saved.dirty[store] = []);
        const at = dirty.indexOf(record.id);
        if (!mine || record.updated_at > mine.updated_at) {
          await RecipeStore.put(store, record, { remote: true });
          if (at >= 0) dirty.splice(at, 1);
          changed++;
        } else if (mine.updated_at > record.updated_at && at < 0) {
          dirty.push(record.id);                 // ours is newer: it still has to be sent
        }
      }
      saved.cursor = page.cursor;
      persist();
      if (!page.hasMore) return changed;
    }
  }

  /** Sends the waiting records in batches; a record stays on the list until the server has answered for it. */
  async function push() {
    const items = [];
    for (const store of STORES) {
      for (const id of (saved.dirty[store] || []).slice()) {
        const record = await RecipeStore.get(store, id);
        if (record && record.updated_at) items.push({ store, record });
      }
    }
    let changed = 0;
    let sent = 0;
    while (sent < items.length) {
      const batch = [];
      let size = 0;
      while (sent + batch.length < items.length && batch.length < BATCH_RECORDS) {
        const item = items[sent + batch.length];
        size += JSON.stringify(item).length;
        if (batch.length && size > BATCH_CHARS) break;
        batch.push(item);
      }
      const result = await call('push', { json: { records: batch } });
      for (const { store, record } of batch) {
        const now = await RecipeStore.get(store, record.id);
        // Changed again while it was on its way: leave it waiting
        if (!now || now.updated_at === record.updated_at) saved.dirty[store] = saved.dirty[store].filter(id => id !== record.id);
      }
      for (const { store, record } of result.stale) {
        await RecipeStore.put(store, record, { remote: true });
        changed++;
      }
      persist();
      sent += batch.length;
    }
    return { sent, changed };
  }

  async function download(id, size) {
    const res = await call('photo', { query: 'size=' + size + '&id=' + encodeURIComponent(id) });
    return res.blob();
  }

  /** Uploads photos the server lacks and fetches the thumbnails this device lacks. */
  async function syncPhotos() {
    const wanted = new Set((await RecipeStore.getAll('recipes')).filter(r => !r.purged).flatMap(r => r.photo_ids || []));
    (await RecipeStore.getAll('cookbooks')).forEach(book => (book.sections || []).forEach(s => { if (s.photo_id) wanted.add(s.photo_id); }));
    const server = await call('photos');
    const have = new Set(server.ids);
    let changed = 0;
    photoMessage = '';
    for (const id of wanted) {
      const photo = await RecipeStore.get('photos', id);
      if (have.has(id) && !photo) {
        const thumb = await download(id, 'thumb');
        await RecipeStore.put('photos', { id, updated_at: new Date().toISOString(), deleted: false, thumb, full: null }, { remote: true });
        changed++;
      } else if (!have.has(id) && photo && photo.full && !photoMessage) {
        const form = new FormData();
        form.append('id', id);
        form.append('thumb', photo.thumb, 'thumb.jpg');
        form.append('full', photo.full, 'full.jpg');
        try {
          await call('photo_put', { form });
        } catch (err) {
          if (!(err.data && err.data.quota)) throw err;
          photoMessage = err.message;
        }
      }
    }
    return changed;
  }

  /** The full-size copy of a photo, downloading and keeping it the first time. Null when it cannot be had now. */
  function fullPhoto(id) {
    if (!fetching.has(id)) {
      fetching.set(id, (async () => {
        const photo = await RecipeStore.get('photos', id);
        if (photo && photo.full) return photo.full;
        if (!photo || !session()) return null;
        try {
          photo.full = await download(id, 'full');
          await RecipeStore.put('photos', photo, { remote: true });
          return photo.full;
        } catch (e) {
          return null;
        }
      })().finally(() => fetching.delete(id)));
    }
    return fetching.get(id);
  }

  async function run() {
    if (!saved.username) return;
    if (!session()) { setStatus('signed-out', 'Sign in again to keep syncing.'); return; }
    setStatus('syncing');
    try {
      let changed = await pull();
      const pushed = await push();
      changed += pushed.changed;
      if (photosDue || changed || pushed.sent) {
        changed += await syncPhotos();
        photosDue = false;
      }
      saved.lastSyncedAt = new Date().toISOString();
      persist();
      setStatus('idle');
      if (changed && hooks.onRemote) await hooks.onRemote();
    } catch (err) {
      photosDue = true;
      setStatus(err.status === 401 ? 'signed-out' : 'error', err.status === 401 ? 'Sign in again to keep syncing.' : err.message);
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

  /** Starts (or continues) syncing for a profile. A new profile sends everything on the device and takes the server's. */
  async function attach(username) {
    if (running) await running;
    if (saved.username !== username) {
      saved = { username, cursor: 0, dirty: {}, lastSyncedAt: null, schema: SCHEMA };
      for (const store of STORES) saved.dirty[store] = (await RecipeStore.getAll(store)).map(r => r.id);
      persist();
    }
    photosDue = true;
    return syncNow();
  }

  /** Forgets everything about the profile (before another takes over the device). */
  async function detach() {
    if (running) await running;
    saved = { username: null, cursor: 0, dirty: {}, lastSyncedAt: null };
    persist();
    setStatus('off');
  }

  function start(options) {
    hooks = options;
    try { saved = Object.assign(saved, JSON.parse(localStorage.getItem(STATE_KEY))); } catch (e) { /* first run */ }
    if (saved.schema !== SCHEMA) { saved.cursor = 0; saved.schema = SCHEMA; persist(); }
    RecipeStore.onChange((store, id) => {
      if (!saved.username || !STORES.includes(store)) return;
      const list = saved.dirty[store] || (saved.dirty[store] = []);
      if (!list.includes(id)) list.push(id);
      persist();
      clearTimeout(timer);
      timer = setTimeout(syncNow, PUSH_DELAY_MS);
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) syncNow(); });
    window.addEventListener('online', () => syncNow());
    setInterval(() => { if (!document.hidden) syncNow(); }, POLL_MS);
  }

  const pending = () => Object.values(saved.dirty).reduce((n, list) => n + list.length, 0);
  const state = () => ({ status, message, photoMessage, lastSyncedAt: saved.lastSyncedAt, pending: pending() });

  return { start, attach, detach, syncNow, fullPhoto, state };
})();
