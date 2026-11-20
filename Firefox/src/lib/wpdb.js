// FACEIT X — wallpaper files (a picture, GIF or video), kept in the extension's own IndexedDB: no size
// limit like storage.local, and the popup, the background and the wallpaper frame on faceit.com (an
// extension page) all share it. Keys: "mine" — your own upload; "c:<hash>" — one taken from the catalog.
(() => {
  'use strict';
  const root = typeof self !== 'undefined' ? self : window;
  if (root.FXWpDb) return;
  const DB = 'fxwp', STORE = 'files';
  let opened = null;
  const open = () => (opened ||= new Promise((ok, fail) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => ok(r.result);
    r.onerror = () => { opened = null; fail(r.error); };
  }));
  const tx = async (mode, fn) => {
    const db = await open();
    return new Promise((ok, fail) => {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      t.oncomplete = () => ok(req?.result);
      t.onerror = t.onabort = () => fail(t.error);
    });
  };
  root.FXWpDb = {
    get: (id) => tx('readonly', (s) => s.get(id)),
    put: (id, blob) => tx('readwrite', (s) => s.put(blob, id)),
    del: (id) => tx('readwrite', (s) => s.delete(id)),
    keys: () => tx('readonly', (s) => s.getAllKeys())
  };
})();
