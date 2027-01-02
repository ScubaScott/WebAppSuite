// Movies store v1.2: IndexedDB persistence, one object store per record type, keyed by id.
// Stores: movies, lists, settings, info (TMDB details, a cache) and shared (what others share, read-only). Deletes are soft
// (deleted: true). When IndexedDB is unavailable an in-memory copy lasts for the session and isPersistent() is false.
const MovieStore = (function () {
  'use strict';

  const DB_NAME = 'movies';
  const DB_VERSION = 2;
  const NAMES = ['movies', 'lists', 'settings', 'info', 'shared'];

  let db = null;
  const listeners = [];
  const memory = {};
  NAMES.forEach(name => { memory[name] = new Map(); });

  /** Opens the database; resolves true when IndexedDB is in use. */
  function open() {
    return new Promise(resolve => {
      if (!window.indexedDB) { resolve(false); return; }
      let req;
      try { req = indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { resolve(false); return; }
      req.onupgradeneeded = () => {
        NAMES.forEach(name => {
          if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name, { keyPath: 'id' });
        });
      };
      req.onsuccess = () => {
        db = req.result;
        db.onversionchange = () => db.close();
        resolve(true);
      };
      req.onerror = () => resolve(false);
      req.onblocked = () => resolve(false);
    });
  }

  /** Runs one request in its own transaction and resolves when the transaction completes. */
  function run(name, mode, action) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(name, mode);
      const req = action(tx.objectStore(name));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  function getAll(name) {
    return db ? run(name, 'readonly', os => os.getAll()) : Promise.resolve([...memory[name].values()]);
  }

  function get(name, id) {
    return db ? run(name, 'readonly', os => os.get(id)) : Promise.resolve(memory[name].get(id));
  }

  /**
   * Writes a record. Listeners are told first, so a change still counts as unsent if the app closes during the write.
   * opts.remote marks a record that came from the server, which listeners are not told about.
   */
  function put(name, record, opts) {
    if (!(opts && opts.remote)) listeners.forEach(fn => fn(name, record.id));
    const written = db ? run(name, 'readwrite', os => os.put(record)) : Promise.resolve(memory[name].set(record.id, record));
    return written.then(() => record);
  }

  /** Registers fn(storeName, id), called for every local write. */
  function onChange(fn) { listeners.push(fn); }

  /** Empties every store (another profile is taking over this device). */
  function clearAll() {
    return Promise.all(NAMES.map(name => (db ? run(name, 'readwrite', os => os.clear()) : Promise.resolve(memory[name].clear()))));
  }

  /** Removes a record completely (used for movie details that are too old to keep). */
  function remove(name, id) {
    if (!db) { memory[name].delete(id); return Promise.resolve(); }
    return run(name, 'readwrite', os => os.delete(id));
  }

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = Math.random() * 16 | 0;
      return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    });
  }

  return { open, getAll, get, put, remove, onChange, clearAll, uuid, now: () => new Date().toISOString(), isPersistent: () => !!db };
})();
