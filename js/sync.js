// Saves the training to the account and brings back what changed on another phone. Only on Cloudflare; the phone stays the full copy.
// Order: first read what is new in the account, then send what waits here. The later change of the same record wins.
import { box, whenChanged, STORES } from './db.js';
import { pull, push } from './cloud.js';
import { fits } from './util.js';

export const saved = { waiting: 0, since: Infinity, full: false };
let hooks, running = null, again = false, timer, wait = 0;

const TRAINING = ['sessions', 'runs', 'activities', 'races', 'bodyweight', 'photos'];
export const isFilled = data => TRAINING.some(k => data[k]?.length) || !!data.program;

// hooks: account() → { id } or null, flush(), applied(list), arrive(info | null), choose(info) → 'account' | 'phone' | null,
//        phoneData(), reload(), changed(), ended()
export async function startSync(h) {
  hooks = h;
  whenChanged(() => { count(); if (!running) soon(3000); else again = true; });
  window.addEventListener('online', () => syncNow());
  document.addEventListener('visibilitychange', () => { if (!document.hidden || saved.waiting) syncNow(); }); // when leaving: send before the phone closes the app
  await count();
}
async function count() {
  const { n, since } = await box.waiting();
  if (n !== saved.waiting || since !== saved.since) { Object.assign(saved, { waiting: n, since }); hooks.changed(); }
}
function soon(ms) { clearTimeout(timer); timer = setTimeout(syncNow, ms); }

export function syncNow() {
  if (!hooks) return Promise.resolve();
  if (running) { again = true; return running; }
  clearTimeout(timer); again = false;
  running = run().then(ok => { wait = ok ? 0 : Math.min(900000, (wait || 15000) * 2); }, e => { wait = 900000; console.warn('sync', e?.message); }).then(async () => {
    running = null;
    await count();
    if (wait) { if (navigator.onLine) soon(wait); } else if (again) soon(1000);
  });
  return running;
}

// → true when everything is saved; false: try again later.
async function run() {
  const me = hooks.account();
  if (!me || !navigator.onLine) return true; // starts again after signing in, or when the internet is back
  const ask = async question => {
    const r = await question;
    if (r.ended) hooks.ended();
    return r.ok ? r : null;
  };
  let state = await box.state();
  if (!state || state.id !== me.id) {
    state = await link(me, ask);
    if (!state) return false;
  }
  for (let page; !page || page.more;) {
    page = await ask(pull(me.id, state.after));
    if (!page) return false;
    hooks.flush();
    state = { ...state, ...place(page) };
    const done = await box.apply(readable(page.records), state);
    if (done.length) hooks.applied(done);
  }
  const skip = new Set();
  let most = 200;
  for (;;) {
    const { notes, records } = await box.next(skip, most);
    if (!notes.length) break;
    const r = await push(me.id, records);
    if (r.ended) hooks.ended();
    if (r.refused && notes.length > 1) { most = 1; continue; } // one of these is not accepted: find it, and send the rest
    if (r.refused) { skip.add(notes[0].id); continue; }
    if (saved.full !== !!r.full) { saved.full = !!r.full; hooks.changed(); }
    if (!r.ok) return false;
    // Nobody else saved in between: this phone has seen everything up to here. Otherwise the next round reads it.
    if (r.rev === state.rev + 1) state = { ...state, rev: r.rev, after: `${r.rev}.~.` }; else again = true;
    await box.sent(notes, state);
    await count();
  }
  return !skip.size;
}
const place = page => (page.more ? { after: page.next } : { after: `${page.rev}.~.`, rev: page.rev });

// Everything that comes in is checked like a backup file. A record that is not right is left out.
function readable(records) {
  const out = [];
  for (const { k, id, t, d } of records) {
    let obj = null;
    if (d != null) { try { obj = JSON.parse(d); } catch (e) { continue; } }
    if (STORES.includes(k) && (d == null || (obj?.id === id && fits(k, obj)))) out.push({ k, id, t, obj });
  }
  return out;
}

// The first time this phone meets this account.
async function link(me, ask) {
  let page = await ask(pull(me.id, '0..'));
  if (!page) return null;
  const phone = hooks.phoneData(), first = page;
  if (!page.rev) { const s = { id: me.id, after: '0.~.', rev: 0 }; await box.sendAll(s); return s; }
  const rows = new Map();
  const info = { sessions: first.has?.sessions || 0, runs: first.has?.runs || 0, total: first.has?.total || 1 };
  const quiet = isFilled(phone) || !(info.sessions || info.runs);
  let at;
  for (let got = 0; ;) {
    readable(page.records).forEach(x => rows.set(`${x.k}/${x.id}`, x));
    got += page.records.length; at = place(page);
    if (!quiet) hooks.arrive({ ...info, got });
    if (!page.more) break;
    page = await ask(pull(me.id, page.next));
    if (!page) { if (!quiet) hooks.arrive({ ...info, got, stuck: true }); return null; }
  }
  const state = { id: me.id, ...at }, data = Object.fromEntries(STORES.map(s => [s, []]));
  for (const x of rows.values()) if (x.obj) data[x.k].push(x.obj);
  const account = { ...data, program: data.meta.find(m => m.id === 'program')?.value };
  let keep = 'account';
  if (isFilled(hooks.phoneData())) {
    if (!isFilled(account)) {
      // Nothing logged in the account yet: the phone's training goes up. An exercise both have by name stays once; the others come down.
      const names = new Set(hooks.phoneData().exercises.map(e => e.name.trim().toLowerCase())), s = { id: me.id, after: '0..', rev: 0 };
      await box.sendAll(s, data.exercises.filter(e => names.has(e.name.trim().toLowerCase())).map(e => ({ k: 'exercises', id: e.id })));
      return s;
    }
    keep = await hooks.choose(account);
  }
  if (!keep) return null;
  if (keep === 'phone') await box.sendAll(state, [...rows.values()].filter(x => x.obj));
  else { await box.adopt(data, state); await hooks.reload(); }
  hooks.arrive(null);
  return state;
}
