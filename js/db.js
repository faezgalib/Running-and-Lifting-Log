// Minimal IndexedDB wrapper. The phone always holds the full copy; the app never waits for the internet.
import { fits } from './util.js';

const DB_NAME = 'lift-run-journey';
const DB_VERSION = 4; // v2: photos store (one optional photo per session or run); v3: activities (bike and swim); v4: outbox and sync (saving to the account)
export const STORES = ['exercises', 'sessions', 'runs', 'races', 'bodyweight', 'photos', 'meta', 'activities'];

// Saving to the account, only on Cloudflare: every change leaves a note in "outbox", in the same transaction as the change itself,
// so nothing can be saved on the phone and forgotten for the account. js/sync.js sends what the notes point to.
const TRACK = typeof document !== 'undefined' && 'cloud' in document.documentElement.dataset;
const PHONE_ONLY = ['draft', 'lastBackup']; // meta that stays on this phone
const ORDER = ['exercises', 'meta', 'sessions', 'runs', 'activities', 'races', 'bodyweight', 'photos']; // sent in this order, photos last
let onChange = () => {};
export const whenChanged = fn => { onChange = fn; };

let dbPromise;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of [...STORES, 'outbox', 'sync']) {
        if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => {
      req.result.onversionchange = () => req.result.close(); // a newer version of the app is opening: do not stand in its way
      req.result.onclose = () => { dbPromise = null; }; // the phone closed it by itself: open it again at the next use
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

const wrap = req => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

// Runs fn in one transaction: everything in it happens, or nothing.
function tx(stores, mode, fn) {
  const begin = () => open().then(db => db.transaction(stores, mode));
  return begin().catch(() => { dbPromise = null; return begin(); }).then(t => new Promise((resolve, reject) => {
    let result, err;
    t.oncomplete = () => resolve(result);
    t.onabort = () => reject(err || t.error);
    const stop = e => { err = e; try { t.abort(); } catch (x) { reject(e); } };
    try { Promise.resolve(fn(t)).then(r => { result = r; }, stop); } catch (e) { stop(e); }
  }));
}
function note(t, store, ids, now = Date.now()) {
  const out = t.objectStore('outbox');
  for (const id of ids) if (!(store === 'meta' && PHONE_ONLY.includes(id))) out.put({ id: `${store}/${id}`, k: store, r: id, t: now, n: `${now}.${Math.random()}` });
}
const change = (stores, fn) => tx(TRACK ? [...stores, 'outbox'] : stores, 'readwrite', fn).then(r => { if (TRACK) onChange(); return r; });

// A change is on the phone only when the database says so, a moment after the screen already shows it. If the app is closed in
// that moment (Finish, then swiped away) the change would be lost and the session open again. So each change is first written
// down at once in localStorage, and taken away when it is saved. What is still there at the next start is saved then.
// Photos are too big for this; they are only remembered as busy.
const HELD = 'lrj-held';
let held = {};
const writeHeld = () => { try { const l = Object.values(held).filter(h => h.k !== 'photos'); if (l.length) localStorage.setItem(HELD, JSON.stringify(l)); else localStorage.removeItem(HELD); } catch (e) { /* no storage: saved a moment later, as before */ } };
const dropHeld = () => { held = {}; writeHeld(); };
function keep(k, id, obj) {
  const key = `${k}/${id}`, h = held[key] = { k, id, obj, t: Date.now() };
  writeHeld();
  return change([k], t => { if (obj) t.objectStore(k).put(obj); else t.objectStore(k).delete(id); if (TRACK) note(t, k, [id]); })
    .then(() => { if (held[key] === h) { delete held[key]; writeHeld(); } });
}
export const busy = (k, id) => `${k}/${id}` in held;
export async function recover() {
  let list = [];
  try { list = JSON.parse(localStorage.getItem(HELD)) || []; } catch (e) { /* nothing readable */ }
  for (const h of Array.isArray(list) ? list : []) {
    if (!h || !STORES.includes(h.k) || !(h.obj ? h.obj.id === h.id && fits(h.k, h.obj) : typeof h.id === 'string')) continue;
    await change([h.k], t => { if (h.obj) t.objectStore(h.k).put(h.obj); else t.objectStore(h.k).delete(h.id); if (TRACK) note(t, h.k, [h.id], h.t); });
  }
  dropHeld();
}
const read = (store, fn) => tx([store], 'readonly', t => wrap(fn(t.objectStore(store))));

export const db = {
  all: store => read(store, s => s.getAll()),
  get: (store, id) => read(store, s => s.get(id)),
  put: (store, obj) => keep(store, obj.id, obj).then(() => obj),
  putMany: (store, arr) => change([store], t => { arr.forEach(o => t.objectStore(store).put(o)); if (TRACK) note(t, store, arr.map(o => o.id)); return arr.length; }),
  del: (store, id) => keep(store, id, null),
  // Restore: replaces everything in one go. If anything fails, all of it is undone and the old data stays.
  replaceAll: data => (dropHeld(), change(STORES, async t => {
    for (const s of STORES) {
      const st = t.objectStore(s), rows = data[s] || [], old = TRACK ? await wrap(st.getAllKeys()) : [];
      st.clear(); rows.forEach(o => st.put(o));
      if (TRACK) note(t, s, new Set([...old, ...rows.map(o => o.id)]));
    }
  })),
  async getMeta(key, fallback = null) {
    const r = await db.get('meta', key);
    return r ? r.value : fallback;
  },
  setMeta: (key, value) => db.put('meta', { id: key, value }),
};

// The other half of saving to the account. state: { id: account, after: how far this phone has read, rev, at: last time all was saved }.
const setState = (t, state) => t.objectStore('sync').put({ ...state, id: 'state', account: state.id });
export const box = {
  state: () => read('sync', s => s.get('state')).then(s => (s ? { ...s, id: s.account } : null)),
  setState: state => tx(['sync'], 'readwrite', t => { setState(t, state); }),
  waiting: () => read('outbox', s => s.getAll()).then(l => ({ n: l.length, since: l.reduce((a, e) => Math.min(a, e.t), Infinity) })),
  // The next changes to send, at most about 250 KB so a slow connection gets somewhere. A record that is gone is sent as deleted.
  next: (skip, most = 200) => tx([...STORES, 'outbox'], 'readonly', async t => {
    const list = (await wrap(t.objectStore('outbox').getAll())).filter(e => !skip.has(e.id)).sort((a, b) => ORDER.indexOf(a.k) - ORDER.indexOf(b.k) || a.t - b.t);
    const notes = [], records = [];
    let size = 0;
    for (const e of list.slice(0, most)) {
      const o = await wrap(t.objectStore(e.k).get(e.r)), d = o ? JSON.stringify(o) : null;
      if (notes.length && size + (d?.length || 0) > 250000) break;
      size += d?.length || 0; notes.push(e); records.push({ k: e.k, id: e.r, t: e.t, d });
    }
    return { notes, records };
  }),
  // Sent: take the notes away, except of a record that was changed again in the meantime.
  sent: (notes, state) => tx(['outbox', 'sync'], 'readwrite', async t => {
    const out = t.objectStore('outbox');
    for (const e of notes) if ((await wrap(out.get(e.id)))?.n === e.n) out.delete(e.id);
    setState(t, state);
  }),
  // Changes made on another phone. If the same record waits here to be sent, the later change of the two wins.
  apply: (list, state) => tx([...STORES, 'outbox', 'sync'], 'readwrite', async t => {
    const out = t.objectStore('outbox'), done = [];
    for (const x of list) {
      const mine = await wrap(out.get(`${x.k}/${x.id}`));
      if (mine && mine.t >= x.t) continue;
      if (mine) out.delete(mine.id);
      if (x.obj) t.objectStore(x.k).put(x.obj); else t.objectStore(x.k).delete(x.id);
      done.push(x);
    }
    setState(t, state);
    return done;
  }),
  // First time on this phone: the account's training replaces what is here (only the built-in exercises, unless the person chose this).
  adopt: (data, state) => (dropHeld(), tx([...STORES, 'outbox', 'sync'], 'readwrite', t => {
    for (const s of STORES) { const st = t.objectStore(s); st.clear(); (data[s] || []).forEach(o => st.put(o)); }
    t.objectStore('outbox').clear(); setState(t, state);
  })),
  // First time for this account: everything on the phone goes up. "gone": what the account has and this phone does not.
  sendAll: (state, gone = []) => tx([...STORES, 'outbox', 'sync'], 'readwrite', async t => {
    for (const s of STORES) note(t, s, await wrap(t.objectStore(s).getAllKeys()));
    for (const x of gone) note(t, x.k, [x.id]);
    setState(t, state);
  }),
  // Another person starts on an empty phone: nothing of the person before stays.
  wipe: () => (dropHeld(), tx([...STORES, 'outbox', 'sync'], 'readwrite', t => { for (const s of [...STORES, 'outbox', 'sync']) t.objectStore(s).clear(); })),
};

export async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
  } catch (e) { /* ignore */ }
  return false;
}
