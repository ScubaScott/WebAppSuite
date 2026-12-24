// Plate store v0.2: IndexedDB persistence for the user's own records, one object store per record type, keyed by id.
// Record types: settings (the one record with id "settings") and the log_entries, recipes and goals stores, which are
// used by their modules, plus water (cups drunk, one record per day whose id is the day). Every record carries id, updated_at (fixed-format ISO UTC) and
// deleted (soft delete). When IndexedDB is unavailable an in-memory copy keeps the app working for the session and
// isPersistent() reports false so Settings can say the data will not be kept.
// Writes announce themselves to onChange listeners (the sync dirty list) unless they are flagged { remote: true }.

const PlateStore = (function () {
  'use strict';

  var DB_NAME = 'plate';
  var DB_VERSION = 2;
  var STORE_NAMES = ['settings', 'log_entries', 'recipes', 'goals', 'water'];

  var db = null;
  var persistent = false;
  var memory = {};
  STORE_NAMES.forEach(function (name) { memory[name] = {}; });
  var changeListeners = [];

  /** Opens the database; resolves true when IndexedDB is in use, false for the in-memory fallback. */
  function open() {
    return new Promise(function (resolve) {
      if (!window.indexedDB) { resolve(false); return; }
      var req;
      try { req = indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { resolve(false); return; }
      req.onupgradeneeded = function () {
        var d = req.result;
        STORE_NAMES.forEach(function (name) {
          if (!d.objectStoreNames.contains(name)) d.createObjectStore(name, { keyPath: 'id' });
        });
      };
      req.onsuccess = function () {
        db = req.result;
        db.onversionchange = function () { db.close(); };   // lets a newer build in another tab upgrade the database
        persistent = true;
        resolve(true);
      };
      req.onerror = function () { resolve(false); };
      req.onblocked = function () { resolve(false); };
    });
  }

  /** Wraps an IndexedDB request in a promise. */
  function wrap(req) {
    return new Promise(function (resolve, reject) {
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  /** All records in a store, including soft-deleted ones. */
  function getAll(name) {
    if (!persistent) return Promise.resolve(Object.keys(memory[name]).map(function (k) { return memory[name][k]; }));
    return wrap(db.transaction(name, 'readonly').objectStore(name).getAll());
  }

  /** Registers fn(storeName, ids), called after every local write. */
  function onChange(fn) { changeListeners.push(fn); }

  /** Tells the listeners which records were written; writes flagged remote came from the server and are not announced. */
  function announce(name, recs, opts) {
    if (opts && opts.remote) return;
    changeListeners.forEach(function (fn) { fn(name, recs.map(function (r) { return r.id; })); });
  }

  /** Inserts or replaces several records in one transaction. */
  function putMany(name, recs, opts) {
    if (!recs.length) return Promise.resolve();
    if (!persistent) {
      recs.forEach(function (r) { memory[name][r.id] = r; });
      announce(name, recs, opts);
      return Promise.resolve();
    }
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(name, 'readwrite');
      var os = tx.objectStore(name);
      recs.forEach(function (r) { os.put(r); });
      tx.oncomplete = function () { announce(name, recs, opts); resolve(); };
      tx.onerror = function () { reject(tx.error); };
      tx.onabort = function () { reject(tx.error); };
    });
  }

  /** Inserts or replaces one record. */
  function put(name, rec, opts) { return putMany(name, [rec], opts).then(function () { return rec; }); }

  /** Hard-deletes every record in one store. */
  function clear(name) {
    if (!persistent) { memory[name] = {}; return Promise.resolve(); }
    return wrap(db.transaction(name, 'readwrite').objectStore(name).clear());
  }

  /** Hard-deletes every record in every store (Delete all data, profile switch). */
  function clearAll() { return Promise.all(STORE_NAMES.map(clear)); }

  /** RFC 4122 version 4 id. */
  function uuid() {
    if (window.crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0;
      return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });
  }

  /** Current time in the fixed ISO format the server compares as text. */
  function nowIso() { return new Date().toISOString(); }

  return {
    open: open, getAll: getAll, put: put, putMany: putMany, clear: clear, clearAll: clearAll, onChange: onChange,
    uuid: uuid, nowIso: nowIso, isPersistent: function () { return persistent; }, storeNames: STORE_NAMES.slice()
  };
})();
