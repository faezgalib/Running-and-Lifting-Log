import { db, STORES, requestPersistence } from './db.js';
import {
  uid, esc, isoDate, isoDateTime, parseLocal, fmtDate, fmtShort, fmtTime, fmtDur, parseDur, parseRest, fmtPace,
  num, fmtKg, e1rm, daysBetween, downloadFile, toCSV,
} from './util.js';
import { classify, STARTER, GROUPS, defaultStep, effStep, ADDED_V24, ADDED_V213, ADDED_V30, ADDED_V44, ALIASES } from './seed.js';
import { recommend, learnFactors, repsOf, workingSets, entryBest, heaviestSet, setsLine, sessionVerdict, bestBefore, pbSets, runVerdict, targetHits } from './recommend.js';
import { convertHevy } from './hevy.js';
import { lineChart, barChart, legend, LOC_COLORS, chartTap } from './charts.js';
import { muscleVolume, muscleFigure, shadeLegend, musclesOf, MUSCLE_NAMES } from './muscles.js';
import { searchExercises } from './search.js';
import { overview, countedSets, GROUPS_SHOWN, whereLabel } from './overview.js';
import {
  generate as genProgram, PRIORITIES, EQUIPMENT, MACHINES, SPLIT_OPTIONS, defaultSplit, SLOTS_BY_SETS, NAME as MUSCLE_LABEL,
  programWeek, isDeloadWeek, deloadSets, setsHabit, adaptPace, skippedTwice, strengthLifts, cycleOf, CYCLE_WEEKS, paceLock, replaceInLock, MULTI_PRESS,
} from './program.js';

// ---------- state ----------
const S = { exercises: [], sessions: [], runs: [], races: [], bodyweight: [], meta: {}, activities: [] };
let draft = null;          // plan being built
let ui = { paceView: 'outdoor', histFilter: 'all', progEx: null, progMetric: 'top', openWhy: {}, hevy: null, picker: null };
// Shown in More. Major.minor: big redesigns bump the major (v3.0), everything else the minor (v2.1, v2.2…).
const APP_VERSION = 'v4.5';
let swReg = null; // service worker registration, used by More → Check for updates
const LOCS = ['Home', 'Gym', 'Offshore'];
const SLEEP = [[4, '≤4'], [5, '5'], [6, '6'], [7, '7'], [8, '8+']];
const RUN_TYPES = ['Easy', 'Tempo', 'Interval', 'Long', 'Race', 'Treadmill'];
// Bike and swim: log only (no records, charts or races). Kept in their own store so running km and pace never mix with them.
const SPORTS = {
  bike: { noun: 'bike ride', settings: ['Indoor', 'Outdoor'], unit: 'km', rateLbl: 'avg km/h' },
  swim: { noun: 'swim', settings: ['Pool', 'Open water'], unit: 'm', rateLbl: 'pace /100 m' },
};
const $app = () => document.getElementById('app');
const exById = id => S.exercises.find(e => e.id === id);
const nowIso = () => isoDateTime(new Date());
const today = () => isoDate(new Date());

async function load() {
  for (const s of STORES) {
    if (s === 'meta') {
      const rows = await db.all('meta');
      S.meta = Object.fromEntries(rows.map(r => [r.id, r.value]));
    } else S[s] = await db.all(s);
  }
  if (!S.exercises.length) {
    S.exercises = STARTER.map(classify);
    await db.putMany('exercises', S.exercises);
  }
  draft = S.meta.draft || null;
  await migrate();
}

// One-off data fixes, each runs once per phone.
async function migrate() {
  const done = S.meta.migrations || [];
  const run = async (id, fn) => { if (!done.includes(id)) { await fn(); done.push(id); } };
  await run('goblet-single-db', async () => {
    const g = S.exercises.find(e => e.name === 'Goblet Squat');
    if (g && g.load !== 'single') { g.load = 'single'; await db.put('exercises', g); }
  });
  await run('multi-press-off', async () => {
    // v4.4 adds "Multi press" to Which machines?. A program that unticked Chest press or Shoulder press keeps it that way.
    const p = S.meta.program, off = p?.answers?.noMachines;
    if (off && (off.includes('Chest press') || off.includes('Shoulder press')) && !off.includes(MULTI_PRESS)) {
      await setMeta('program', { ...p, answers: { ...p.answers, noMachines: [...off, MULTI_PRESS] } });
    }
  });
  await db.setMeta('migrations', done); S.meta.migrations = done;
  await upkeepExercises();
  await adaptProgram();
}

// Runs on every start and is safe to repeat: renames an exercise the owner typed under a known alias
// (e.g. "row cable" → "Seated Cable Row", keeping its logged sets) and adds any built-in exercise that is missing.
async function upkeepExercises() {
  const byName = name => S.exercises.find(e => e.name.trim().toLowerCase() === name.toLowerCase());
  for (const [alias, canonical] of Object.entries(ALIASES)) {
    const typed = byName(alias);
    if (!typed) continue;
    if (byName(canonical)) continue; // the standard one already exists: leave the owner's copy alone
    const std = classify(canonical);
    Object.assign(typed, { ...std, id: typed.id, archived: !!typed.archived, repMin: typed.repMin || std.repMin, repMax: typed.repMax || std.repMax });
    await db.put('exercises', typed);
  }
  const missing = [...ADDED_V24, ...ADDED_V213, ...ADDED_V30, ...ADDED_V44].filter(n => !byName(n)).map(classify);
  if (missing.length) { S.exercises.push(...missing); await db.putMany('exercises', missing); }
  // v2.13: gym machines and cables go up 5 kg, Smith 10 kg. Fix the old 2.5 kg step and names the old rules misread
  // ("Machine" contains "chin" → back; "(Smith Machine)" → dumbbell). Id, sets and rep range stay.
  for (const e of S.exercises) {
    if (e.kind !== 'lift' || e.format !== 'wr') continue;
    const std = classify(e.name), before = JSON.stringify([e.equipment, e.step, e.group]);
    if (['machine', 'cable', 'smith'].includes(std.equipment) && e.equipment === 'dumbbell') e.equipment = std.equipment;
    if (['machine', 'cable', 'smith'].includes(e.equipment) && (e.step === 2.5 || e.step === 1.5 || e.step == null)) { e.step = defaultStep(e.equipment); e.load = 'single'; }
    if (e.group === 'back' && /\bmachine\b/i.test(e.name) && !/row|pulldown|pull up|\bchin\b|rear delt/i.test(e.name)) e.group = std.group;
    if (JSON.stringify([e.equipment, e.step, e.group]) !== before) await db.put('exercises', e);
  }
}

const save = (store, obj) => {
  const arr = S[store];
  const i = arr.findIndex(x => x.id === obj.id);
  if (i >= 0) arr[i] = obj; else arr.push(obj);
  return db.put(store, obj);
};
const remove = (store, id) => { S[store] = S[store].filter(x => x.id !== id); return db.del(store, id); };
const setMeta = (k, v) => { S.meta[k] = v; return db.setMeta(k, v); };

let saveTimer;
const saveSoon = (store, obj) => { clearTimeout(saveTimer); saveTimer = setTimeout(() => save(store, obj), 300); };

function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2400);
}

// Styled dialogs in place of the browser's confirm() and alert(). ask() resolves true (OK) or false (Cancel,
// Escape, tap outside, or Back). The dialog has its own history entry, so Android Back closes it, and the answer
// arrives only after that entry is gone, so a follow-up navigation never races the Back.
let dlg = null;
function ask(message, { title = '', ok = 'OK', cancel = 'Cancel', danger = false, html = '' } = {}) {
  if (dlg) return Promise.resolve(false);
  return new Promise(resolve => {
    const wrap = document.createElement('div');
    wrap.className = 'dlgwrap';
    wrap.innerHTML = `<div class="dlg" role="alertdialog" aria-modal="true">${title ? `<h2>${esc(title)}</h2>` : ''}${message ? `<p>${esc(message)}</p>` : ''}${html}
      <div class="bt">${cancel ? `<button class="btn" data-cancel>${esc(cancel)}</button>` : ''}<button class="btn ${danger ? 'danger' : 'primary'}" data-ok>${esc(ok)}</button></div></div>`;
    document.body.appendChild(wrap);
    dlg = { wrap, resolve, result: false };
    history.pushState({ ...(history.state || {}), dlg: 1 }, '', location.hash || '#/');
    const answer = v => { if (dlg && dlg.wrap === wrap && !dlg.leaving) { dlg.result = v; dlg.leaving = true; history.back(); } };
    wrap.addEventListener('click', ev => {
      if (ev.target.closest('[data-ok]')) answer(true);
      else if (ev.target.closest('[data-cancel]') || ev.target === wrap) answer(false);
    });
    dlg.answer = answer;
    wrap.querySelector('[data-ok]').focus();
  });
}
const tell = (message, title = '') => ask(message, { title, cancel: null });
// Called from popstate: the dialog's history entry is gone, so close it and answer.
function closeDialog() {
  const d = dlg; dlg = null;
  d.wrap.remove();
  d.resolve(d.result);
}
document.addEventListener('keydown', ev => { if (ev.key === 'Escape' && dlg) dlg.answer(false); });

// ---------- helpers ----------
const doneSessions = () => S.sessions.filter(s => s.status === 'done');
const activeSession = () => S.sessions.find(s => s.status === 'active');
// Deload sessions are lighter on purpose: they never feed targets, personal bests or verdicts.
const recSessions = () => S.sessions.filter(s => !s.program?.deload);
// Location in lists and headers: plain grey text. Location colours are kept for the charts.
const locBadge = l => (l ? `<span class="badge">${l}</span>` : '');
// Line icons (24×24, stroke). One set for the whole app.
const ICONS = {
  back: 'M15 6l-6 6 6 6', chev: 'M9 6l6 6-6 6', check: 'M5 12.5l4.5 4.5L19 7', arrow: 'M5 12h14M13 6l6 6-6 6',
  lift: 'M5 9v6M8 7v10M16 7v10M19 9v6M8 12h8', run: 'M3 14.5l6-3.5 5 4.5 7-5',
  cam: 'M4 8h3l2-3h6l2 3h3v11H4z', trophy: 'M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0zM17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z', lock: 'M5 11h14v10H5zM8 11V8a4 4 0 0 1 8 0v3',
  share: 'M12 15V4M7 9l5-5 5 5M5 14v5h14v-5', save: 'M12 4v11M7 10l5 5 5-5M5 20h14', cal: 'M4 4h16v17H4zM8 2v4M16 2v4M8 11h8M8 15h5',
  flag: 'M5 21V4h11l-1.5 4L19 10v6H9', scale: 'M3.5 4h17v16h-17zM8.5 9.5a5 5 0 0 1 7 0L12 13',
  grid: 'M4 4h16v16H4zM4 10h16M4 15h16M10 4v16', restore: 'M4 12a8 8 0 1 0 2.5-5.8M4 4v4h4',
  import: 'M12 4v11M7 10l5 5 5-5M5 20h14', list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  faster: 'M4 16l6-6 4 4 6-7M15 7h5v5', plus: 'M12 5v14M5 12h14',
  up: 'M12 19V5M6 11l6-6 6 6', down: 'M12 5v14M6 13l6 6 6-6', x: 'M6 6l12 12M18 6L6 18',
  bike: 'M2 17a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0-7 0M15 17a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0-7 0M5.5 17l3.5-8h6l3.5 8M9 9l3.2 8H5.5M15 9l-1.2-3.2H11.5',
  swim: 'M2 18.5c2 0 2-1.5 4-1.5s2 1.5 4 1.5 2-1.5 4-1.5 2 1.5 4 1.5 2-1.5 4-1.5M4.5 13.5l5.5-4 3.5 3 3.5-2.5M16 6.5a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0-3.2 0',
};
const icon = (name, size = 18, sw = 2) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[name]}"/>${name === 'cam' ? '<circle cx="12" cy="13" r="3.5"/>' : ''}</svg>`;
const BACK = icon('back', 18, 2.4), UP = icon('up', 15, 2.2), DOWN = icon('down', 15, 2.2), XX = icon('x', 15, 2.2);
const CHEV = `<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS.chev}"/></svg>`;
const DAY3 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
// Distances in summaries: always one decimal ("9.0 km"), so the week cards line up.
// File sizes: KB under 1 MB (so a small photo never shows "0.0 MB"), else MB with one decimal.
const fmtSize = b => (b < 1048576 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(1)} MB`);
const fmtKm = km => (Math.round((km || 0) * 10) / 10).toFixed(1);
// Bike and swim text: "Indoor bike", "Pool swim"; distance in km (bike) or m (swim); km/h or pace per 100 m.
const actTitle = a => (a.sport === 'bike' ? (a.setting ? `${a.setting} bike` : 'Bike ride') : (a.setting ? `${a.setting} swim` : 'Swim'));
const fmtM = m => Math.round(m).toLocaleString('en-US');
const actDist = a => (!(a.dist > 0) ? '' : a.sport === 'swim' ? `${fmtM(a.dist)} m` : `${+a.dist.toFixed(1)} km`);
const actRate = a => (!(a.dist > 0 && a.durSec > 0) ? '' : a.sport === 'swim' ? `${fmtDur(Math.round(a.durSec / (a.dist / 100)))} /100 m` : `${(a.dist / (a.durSec / 3600)).toFixed(1)} km/h`);
const chips = (name, opts, val) => `<div class="chips">${opts.map(([v, label]) => `<button class="chip ${String(v) === String(val) ? 'on' : ''}" data-act="chip" data-name="${name}" data-val="${esc(v)}">${esc(label)}</button>`).join('')}</div>`;
const weekKey = iso => { const d = parseLocal(iso); const day = (d.getDay() + 6) % 7; d.setDate(d.getDate() - day); return isoDate(d); };
const isLift = ex => ex && ex.kind === 'lift';
const unitW = ex => (ex.load === 'total' ? 'kg total' : 'kg');
const sides = ex => ex.unilateral || ex.perSide;

function fmtTarget(rec, ex) {
  if (!rec || rec.kind !== 'rec') return '';
  const w = rec.weight != null && ex.format === 'wr' ? ` @ ${fmtKg(rec.weight)} ${unitW(ex)}` : '';
  const per = rec.repsBySet || [];
  const side = sides(ex) ? '/side' : '';
  if (per.length > 1 && new Set(per).size > 1) return `${per.join(', ')} reps${side}${w}`;
  return `${rec.sets} × ${rec.reps}${side}${w}`;
}

function fmtSet(s, ex) {
  const side = (l, r, u) => (l != null || r != null ? `R ${r ?? '–'}${u} · L ${l ?? '–'}${u}` : null);
  let out;
  if (ex.format === 'hold') out = (sides(ex) && side(s.secL, s.secR, 's')) || `${s.sec ?? '–'}s`;
  else if (ex.format === 'dist') out = `${s.m ?? '–'} m`;
  else {
    const reps = (sides(ex) && side(s.rL, s.rR, '')) || `${s.r ?? '–'}`;
    out = ex.format === 'wr' && s.w != null ? `${fmtKg(s.w)} × ${reps}` : `${reps} reps`;
  }
  const dropReps = d => (d.rL != null || d.rR != null ? `R${d.rR ?? '–'}/L${d.rL ?? '–'}` : `${d.r ?? '–'}`);
  if (s.drop && s.drop.length) out += ` <span class="muted">→ ${s.drop.map(d => `${fmtKg(d.w)}×${dropReps(d)}`).join(' → ')}</span>`;
  return out;
}

const exName = ex => `<button class="exname" data-act="showHist" data-id="${ex.id}">${esc(ex.name)}</button>`;

function lastText(last, ex) {
  if (!last) return 'No history yet.';
  return `Last (${fmtShort(last.date)}, ${last.location}): ${last.sets.map(s => fmtSet(s, ex)).join(', ')}`;
}

// ---------- router ----------
const routes = {};
function route() {
  const [path, ...args] = (location.hash.slice(2) || '').split('/');
  const fn = routes[path] || routes[''];
  if (path !== 'run') { ui.runEdit = null; ui.runAnimated = false; }
  if (path !== 'races') ui.raceEdit = null;
  if (path !== 'program') { ui.progForm = null; ui.progMachines = false; ui.progDay = null; }
  if (path !== 'session' || args[0] !== ui.justFinished) ui.justFinished = null; // the "You nailed it" line shows once, right after Finish
  ui.picker = null; ui.hist = null; ui.photoView = null; ui.daySheet = null;
  render(fn, args);
  window.scrollTo(0, restoreY != null ? restoreY : 0);
  restoreY = null;
}
let restoreY = null; // set by Back so a list reopens where you left it
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
// Remember the scroll position of the page we are leaving, so Back can return to it.
const rememberY = () => { if (history.state) history.replaceState({ ...history.state, y: window.scrollY }, '', location.hash || '#/'); };
let current = null;
function render(fn = current?.fn, args = current?.args || []) {
  current = { fn, args };
  const tab = fn.tab || '';
  $app().innerHTML = `<main>${fn(...args)}</main>${nav(tab)}`;
  if (fn.after) fn.after(...args);
}
const rerender = () => { const y = window.scrollY; render(); window.scrollTo(0, y); };

// ---------- navigation (Android-style Back) ----------
// History stays shallow: Home (depth 0) → tab or page (1) → detail (2), plus one entry while a sheet is open.
// Back on Home leaves the app, Back on a tab returns Home, Back on a detail returns to its parent, Back closes sheets.
const TABS = ['#/', '#/history', '#/progress', '#/more'];
const depth = () => (history.state && history.state.d) || 0;
let pendingTab = null, ignorePop = 0, sheetOpen = false;
function go(h) {
  dropSheet();
  rememberY();
  history.pushState({ d: depth() + 1 }, '', h);
  route();
}
function goReplace(h) {
  dropSheet();
  history.replaceState({ d: depth() }, '', h);
  route();
}
function goTab(h) {
  dropSheet();
  const d = depth();
  if (h === '#/') { if (d === 0) route(); else history.go(-d); return; }
  if (d === 0) { history.pushState({ d: 1 }, '', h); route(); return; }
  pendingTab = h;
  history.go(-d);
}
function goBack(fallback = '#/') { if (depth() > 0) history.back(); else goReplace(fallback); }
function openSheet() {
  if (sheetOpen) return;
  sheetOpen = true;
  history.pushState({ d: depth() + 1, sheet: 1 }, '', location.hash || '#/');
}
function closeSheet() {
  ui.picker = null; ui.hist = null; ui.photoView = null; ui.daySheet = null;
  if (sheetOpen) { sheetOpen = false; ignorePop++; history.back(); }
  rerender();
}
// Leaving the page while a sheet is open: forget the sheet; its history entry is replaced or skipped.
function dropSheet() { if (sheetOpen) { sheetOpen = false; ui.picker = null; ui.hist = null; ui.photoView = null; ui.daySheet = null; } }
window.addEventListener('popstate', () => {
  if (dlg) { closeDialog(); return; }
  if (ignorePop) { ignorePop--; return; }
  if (sheetOpen) { sheetOpen = false; ui.picker = null; ui.hist = null; ui.photoView = null; ui.daySheet = null; rerender(); return; }
  if (pendingTab) { const h = pendingTab; pendingTab = null; history.pushState({ d: 1 }, '', h); }
  // Home always opens at the top. Pages reached by Back (e.g. the History list after a session) keep their position;
  // tabs opened from the menu are fresh entries without a saved position, so they open at the top too.
  const st = history.state || {};
  restoreY = (location.hash || '#/') === '#/' ? null : (st.y ?? null);
  route();
});

function nav(tab) {
  const items = [['', 'Home', 'M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z'], ['history', 'History', 'M12 7v5l3 2M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9z'], ['progress', 'Progress', 'M4 19V9m6 10V5m6 14v-7m4 7H2'], ['more', 'More', 'M5 12h.01M12 12h.01M19 12h.01']];
  return `<nav class="tabbar">${items.map(([h, l, d]) => `<a href="#/${h}" class="${tab === h ? 'on' : ''}">${h === 'more' && backupDue() ? '<i class="dot" aria-label="Backup due"></i>' : ''}<svg viewBox="0 0 24 24"><path d="${d}"/></svg><span>${l}</span></a>`).join('')}</nav>`;
}

// ---------- HOME ----------
routes[''] = function home() {
  const act = activeSession();
  const wk = weekKey(nowIso());
  const wkSess = doneSessions().filter(s => weekKey(s.start) === wk);
  const wkRuns = S.runs.filter(r => weekKey(r.date) === wk);
  const wkActs = S.activities.filter(a => weekKey(a.date) === wk);
  const wkSets = wkSess.reduce((a, s) => a + s.entries.reduce((b, e) => b + (isLift(exById(e.exId)) ? workingSets(e, exById(e.exId)).length : 0), 0), 0);
  const km = wkRuns.reduce((a, r) => a + (r.distKm || 0), 0);
  // Monday → Sunday of this week: mint = lifted, blue = ran, biked or swam (cardio), both = half and half, grey = rest.
  const mon = parseLocal(wk), todayIso = today();
  const days = [...'MTWTFSS'].map((letter, i) => {
    const d = new Date(mon); d.setDate(mon.getDate() + i);
    const iso = isoDate(d);
    const l = wkSess.some(s => s.start.slice(0, 10) === iso), r = [...wkRuns, ...wkActs].some(x => x.date.slice(0, 10) === iso);
    return `<div class="${iso === todayIso ? 'today' : ''}"><i class="${l && r ? 'lr' : l ? 'l' : r ? 'r' : ''}"></i><span>${letter}</span></div>`;
  }).join('');
  // Home: logo and the daily line, this week (working sets as the hero), the two actions, a short Recent list.
  const [quote, author] = dailyLine().split(' — ');
  const d = new Date();
  return `
  <div class="home">
  <header class="hero">
    <img src="icons/logo.png" alt="" width="116" height="87">
    <div class="brand">LIFT RUN JOURNEY</div>
  </header>
  <section class="poster">
    <div class="rule"></div>
    <p class="q">${esc(quote)}</p>
    ${author ? `<div class="by">${esc(author.toUpperCase())}</div>` : ''}
    <div class="greet">${greeting()} · ${DAY3[d.getDay()]} ${d.getDate()} ${MON3[d.getMonth()]}</div>
  </section>
  <section class="card wkcard">
    <div class="lbl2">THIS WEEK</div>
    <div class="wkhero"><b>${wkSets}</b><span>working set${wkSets === 1 ? '' : 's'}</span></div>
    <div class="wkdays">${days}</div>
    <div class="wk">
      <span><b>${wkSess.length}</b> session${wkSess.length === 1 ? '' : 's'}</span>
      <span class="km"><b>${fmtKm(km)}</b> km run</span>
      <span class="key"><span><i style="background:var(--accent)"></i>lift</span><span><i style="background:var(--run)"></i>cardio</span></span>
    </div>
  </section>
  ${act ? `<a class="card resume" href="#/workout/${act.id}"><b>Session in progress</b><span>${act.location ? `${act.location} · ` : ''}started ${fmtTime(act.start)} · ${act.entries.length} exercises</span><span class="go">Resume →</span></a>` : ''}
  <div class="cta">
    <button class="btn primary two" data-act="newPlan"><span class="t">Lift</span><span class="s">Start a session</span><span class="go">${icon('arrow', 20)}</span></button>
    <button class="btn two run" data-act="goto" data-h="#/run/new"><span class="t">Run</span><span class="s">Log a run</span><span class="go">${icon('arrow', 20)}</span></button>
  </div>
  <div class="hh"><span>RECENT</span><a href="#/history">See all</a></div>
  ${homeRecent(5)}
  </div>`;
};
routes[''].tab = '';

const LINES = [
  'No human is limited. — Eliud Kipchoge',
  'Consistency beats intensity.', 'Small steps, every day.', 'Show up. The rest follows.',
  'Progress, not perfection.', 'Strong body, calm mind.', 'Today counts.', 'Train smart, recover well.',
  'Every session is a deposit.', 'Slow is smooth, smooth is fast.', 'Your only competition is yesterday.',
  'Rest is part of the plan.', 'Good form first, weight second.', 'Earn the next kilo.', 'Steady miles build strong legs.',
];
function greeting() {
  const h = new Date().getHours();
  return h < 11 ? 'Good morning' : h < 15 ? 'Good afternoon' : h < 19 ? 'Good evening' : 'Good night';
}
function dailyLine() {
  const d = new Date();
  const doy = Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 864e5);
  if (d.getDay() === 0) return LINES[0]; // Sundays: Kipchoge
  return LINES[doy % LINES.length];
}
// A short day for lists: "Today", a weekday within the last 6 days, else "Sun 13" (with the month once it is older).
function shortDay(iso) {
  const ago = daysBetween(iso.slice(0, 10), today());
  const d = parseLocal(iso);
  if (ago === 0) return 'Today';
  if (ago > 0 && ago < 7) return DAY3[d.getDay()];
  if (ago > 0 && ago < 28) return `${DAY3[d.getDay()]} ${d.getDate()}`;
  return fmtShort(iso);
}

// Home "Recent": at most 5 rows, one short summary line each (the full list lives in History).
// The location is plain grey text: location colours belong to the charts only.
function homeRecent(limit = 5) {
  const items = [
    ...doneSessions().map(s => ({ d: s.start, s })),
    ...S.runs.map(r => ({ d: r.date, r })),
    ...S.activities.map(a => ({ d: a.date, a })),
  ].sort((a, b) => (a.d < b.d ? 1 : -1)).slice(0, limit);
  if (!items.length) return '<p class="muted small">Nothing logged yet.</p>';
  const right = (iso, l) => `<div class="rl">${shortDay(iso)}${l ? `<span>${l}</span>` : ''}</div>`;
  return `<div class="recent-home">${items.map(i => {
    if (i.a) {
      const a = i.a;
      const sub = [actDist(a), a.durSec ? fmtDur(a.durSec) : '', actRate(a)].filter(Boolean).join(' · ');
      return `<a class="rr" href="#/run/${a.id}"><span class="ico" style="color:var(--run)">${icon(a.sport)}</span><div class="rt"><b>${esc(actTitle(a))}</b><span>${sub}</span></div>${right(a.date, a.location)}</a>`;
    }
    if (i.r) {
      const r = i.r;
      const title = r.type === 'Race' && r.raceName ? esc(r.raceName) : `${r.type === 'Treadmill' ? 'Treadmill' : r.type} run`;
      const sub = r.type === 'Race' ? `${r.distKm} km · ${fmtDur(r.durSec)}` : `${r.distKm} km · ${fmtPace(r.durSec, r.distKm)}`;
      return `<a class="rr" href="#/run/${r.id}"><span class="ico" style="color:var(--run)">${icon('run')}</span><div class="rt"><b>${title}</b><span>${sub}</span></div>${right(r.date, r.location)}</a>`;
    }
    const s = i.s;
    const sets = s.entries.reduce((a, e) => a + e.sets.length, 0);
    const n = s.entries.length;
    const onlyMob = s.entries.every(e => exById(e.exId)?.kind === 'mobility');
    return `<a class="rr" href="#/session/${s.id}"><span class="ico" style="color:var(--accent)">${icon('lift')}</span><div class="rt"><b>${onlyMob ? 'Mobility' : 'Lifting'}</b><span>${n} exercise${n === 1 ? '' : 's'} · ${sets} set${sets === 1 ? '' : 's'}</span></div>${right(s.start, s.location)}</a>`;
  }).join('')}</div>`;
}
function backupDue() {
  if (!doneSessions().length && !S.runs.length && !S.activities.length) return false;
  const lb = S.meta.lastBackup;
  return !lb || daysBetween(lb.slice(0, 10), today()) >= 7;
}

// A segmented control (one choice). Same data-act as chips, so the existing handler applies.
const seg = (name, opts, val) => `<div class="seg">${opts.map(([v, label]) => `<button class="${String(v) === String(val) ? 'on' : ''}" data-act="chip" data-name="${name}" data-val="${esc(v)}">${esc(label)}</button>`).join('')}</div>`;

// History: grouped by month, a thin stripe on each row (mint = session, blue = run, bike or swim).
function activityList(limit, filter = 'all') {
  const items = [
    ...(filter !== 'run' ? doneSessions().map(s => ({ t: 'lift', d: s.start, s })) : []),
    ...(filter !== 'lift' ? S.runs.map(r => ({ t: 'run', d: r.date, r })) : []),
    ...(filter !== 'lift' ? S.activities.map(a => ({ t: 'act', d: a.date, a })) : []),
  ].sort((a, b) => (a.d < b.d ? 1 : -1)).slice(0, limit);
  if (!items.length) return `<p class="muted">Nothing logged yet.</p>`;
  const row = i => {
    if (i.t === 'act') {
      const a = i.a, dist = actDist(a), time = a.durSec ? fmtDur(a.durSec) : '';
      return `<a class="row r" href="#/run/${a.id}"><div><b>${esc(actTitle(a))}</b><span class="muted small">${fmtDate(a.date)}</span></div><div class="right"><b>${dist || time}</b><span class="muted small">${dist ? actRate(a) || time : ''}</span></div></a>`;
    }
    if (i.t === 'run') {
      const r = i.r;
      return `<a class="row r" href="#/run/${r.id}"><div><b>${r.type === 'Race' && r.raceName ? esc(r.raceName) : `${r.type} run`}${camMark(r.id)}</b><span class="muted small">${fmtDate(r.date)}</span></div><div class="right"><b>${r.distKm} km</b><span class="muted small">${fmtPace(r.durSec, r.distKm)}</span></div></a>`;
    }
    const s = i.s;
    const names = s.entries.map(e => exById(e.exId)?.name || '?');
    return `<a class="row" href="#/session/${s.id}"><div><b>${fmtDate(s.start)}${camMark(s.id)}</b><span class="muted clamp">${esc(names.join(', '))}</span></div><div class="right">${locBadge(s.location)}<span class="muted small">${s.entries.length} ex</span></div></a>`;
  };
  const groups = [];
  for (const i of items) {
    const k = i.d.slice(0, 7);
    if (!groups.length || groups[groups.length - 1].k !== k) groups.push({ k, items: [] });
    groups[groups.length - 1].items.push(i);
  }
  const thisYear = String(new Date().getFullYear());
  return groups.map(g => {
    const [y, m] = g.k.split('-');
    const ses = g.items.filter(i => i.t === 'lift').length;
    const km = g.items.filter(i => i.t === 'run').reduce((a, i) => a + (i.r.distKm || 0), 0);
    const runs = g.items.filter(i => i.t === 'run').length;
    const nOf = sp => g.items.filter(i => i.t === 'act' && i.a.sport === sp).length, bikes = nOf('bike'), swims = nOf('swim');
    const sum = [ses ? `<b>${ses}</b> session${ses === 1 ? '' : 's'}` : '', runs ? `<b class="km">${fmtKm(km)}</b> km` : '',
      bikes ? `<b class="km">${bikes}</b> bike${bikes === 1 ? '' : 's'}` : '', swims ? `<b class="km">${swims}</b> swim${swims === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
    return `<div class="monthh"><span>${MONTHS_FULL[+m - 1].toUpperCase()}${y === thisYear ? '' : ` ${y}`}</span><span>${sum}</span></div><div class="list histlist">${g.items.map(row).join('')}</div>`;
  }).join('');
}

// ---------- PLAN ----------
function newDraft() {
  return { location: null, sleep: null, exIds: [] };
}
const saveDraft = () => setMeta('draft', draft);

routes.plan = function plan() {
  if (!draft) draft = newDraft();
  const ctx = planCtx();
  const learned = learnFactors(recSessions(), S.exercises);
  const lastSame = draft.location ? doneSessions().filter(s => s.location === draft.location).sort((a, b) => (a.start < b.start ? 1 : -1))[0] : null;
  const list = draft.exIds.map((id, i) => {
    const ex = exById(id);
    if (!ex) return '';
    const rec = recommend(ex, { ...ctx, position: i }, { sessions: recSessions(), runs: S.runs, activities: S.activities, learned });
    const why = ui.openWhy['p' + id];
    return `<div class="card ex">
      <div class="exhead"><span class="num">${i + 1}</span>${exName(ex)}
        <span class="tools"><button class="icon" data-act="mv" data-i="${i}" data-d="-1" aria-label="Move up">${UP}</button><button class="icon" data-act="mv" data-i="${i}" data-d="1" aria-label="Move down">${DOWN}</button><button class="icon" data-act="rmPlan" data-i="${i}" aria-label="Remove">${XX}</button></span></div>
      ${rec.kind === 'rec' ? `<div class="target">${fmtTarget(rec, ex)}</div>
        <button class="link" data-act="why" data-k="p${id}">${why ? 'Hide' : 'Why?'}</button>
        ${why ? `<ul class="why">${rec.reasons.map(r => `<li>${esc(r)}</li>`).join('')}<li class="muted">${esc(lastText({ date: rec.base.date, location: rec.base.location, sets: rec.base.sets }, ex))}</li></ul>` : ''}`
      : `<div class="muted small">${esc(rec.kind === 'last' ? lastText(rec.last, ex) : rec.reasons[0] || 'No history yet.')}</div>`}
    </div>`;
  }).join('');
  const ready = draft.location && draft.exIds.length;
  return `
  <header class="top"><button class="back" data-act="back" data-h="#/" aria-label="Back">${BACK}</button><h1>Plan session</h1></header>
  ${planProgramHtml()}
  <section class="card">
    <label>Location</label>${chips('location', LOCS.map(l => [l, l]), draft.location)}
    <label>Sleep last night (h)</label>${chips('sleep', SLEEP, draft.sleep)}
    ${draft.location === 'Offshore' ? '<p class="muted small">Offshore: sleep is recorded, but targets follow your previous offshore sessions.</p>' : ''}
  </section>
  <section>
    <h2>Exercises <span class="small">${draft.exIds.length ? `${draft.exIds.length} planned` : ''}</span></h2>
    ${list || '<p class="muted">Add the exercises you plan to do today, in order.</p>'}
    <div class="actions">
      <button class="btn add" data-act="openPicker" data-mode="plan">+ Add exercise</button>
      ${lastSame && !draft.exIds.length ? `<button class="btn ghost" data-act="copyLast" data-id="${lastSame.id}">Copy last ${draft.location} session</button>` : ''}
    </div>
  </section>
  <div class="sticky"><button class="btn primary wide" data-act="startSession" ${ready ? '' : 'disabled'}>${draft.location ? 'Start' : 'Pick a location to start'}</button></div>
  ${pickerHtml()}${histHtml()}${daySheetHtml()}`;
};

function planCtx() {
  return { location: draft.location || 'Home', sleep: draft.sleep != null ? +draft.sleep : null, start: nowIso() };
}

// ---------- exercise picker (modal) ----------
function pickerHtml() {
  if (!ui.picker) return '';
  const q = (ui.picker.q || '').toLowerCase().trim();
  const lastUsed = {}, counts = {};
  doneSessions().forEach(s => s.entries.forEach(e => { counts[e.exId] = (counts[e.exId] || 0) + 1; if (!lastUsed[e.exId] || lastUsed[e.exId] < s.start) lastUsed[e.exId] = s.start; }));
  const selected = new Set(ui.picker.mode === 'plan' ? draft.exIds : []);
  const prog = ui.picker.mode === 'progress';
  const pool = S.exercises.filter(e => (prog ? e.kind !== 'mobility' && lastUsed[e.id] : !e.archived));
  // Forgiving search: names, RDL/DB/BB, muscle names, small typos. Nothing by name → "Did you mean".
  const mainMuscles = ex => Object.entries(musclesOf(ex) || {}).filter(([, v]) => v >= 0.5).map(([k]) => MUSCLE_NAMES[k]);
  const { matches: list, suggestions } = searchExercises(pool, q, mainMuscles);
  // Recent: the 5 most recently used exercises (only when not searching). Everything else A–Z.
  const recent = q || prog ? [] : list.filter(e => lastUsed[e.id]).sort((a, b) => (lastUsed[a.id] < lastUsed[b.id] ? 1 : -1)).slice(0, 5);
  const recentIds = new Set(recent.map(e => e.id));
  const az = arr => [...arr].sort((a, b) => a.name.localeCompare(b.name));
  const byKind = k => az(list.filter(e => e.kind === k && !recentIds.has(e.id)));
  const item = (e, why = '') => `<button class="pick ${selected.has(e.id) ? 'on' : ''}" data-act="pick" data-id="${e.id}"><span>${esc(e.name)}</span><span class="muted small">${why ? esc(why) : prog ? `${counts[e.id] || 0} sessions` : lastUsed[e.id] ? fmtShort(lastUsed[e.id]) : e.group}</span></button>`;
  const dym = suggestions.length ? `<h3 class="dym">Did you mean</h3>${suggestions.map(x => item(x.ex, x.why)).join('')}` : '';
  const block = (title, arr, cls = '') => (arr.length ? `<h3 class="${cls}">${title}</h3>${arr.map(e => item(e)).join('')}` : '');
  return `<div class="modal"><div class="sheet">
    <div class="sheethead"><input id="pickq" type="search" placeholder="Search exercises" value="${esc(ui.picker.q || '')}" autocomplete="off"><button class="btn small" data-act="closePicker">Done</button></div>
    <div class="sheetbody">
      ${recent.length ? `<div class="recent">${block('Recent', recent, 'recenth')}</div>` : ''}
      ${prog ? block('Exercises · A–Z', az(list)) : block(q ? 'Lifts' : 'Lifts · A–Z', byKind('lift'))}${prog ? '' : `${block('Core · A–Z', byKind('core'))}${block('Mobility · A–Z', byKind('mobility'))}`}
      ${dym}
      ${q && !list.length && !suggestions.length ? '<p class="muted small">No exercise found.</p>' : ''}
      ${q && !prog && !list.some(e => e.name.toLowerCase() === q) ? `<button class="btn ghost wide" data-act="createEx">+ Create "${esc(ui.picker.q)}"</button>${suggestions.length ? '<p class="muted small center">Only for a new exercise. A typo makes a separate history.</p>' : ''}` : ''}
    </div></div></div>`;
}

// ---------- exercise history (bottom sheet) ----------
function histHtml() {
  if (!ui.hist) return '';
  const ex = exById(ui.hist);
  if (!ex) return '';
  const rows = doneSessions()
    .map(s => ({ s, e: s.entries.find(x => x.exId === ex.id) }))
    .filter(x => x.e && x.e.sets.length)
    .sort((a, b) => (a.s.start < b.s.start ? 1 : -1))
    .slice(0, 10);
  const pts = [...rows].reverse().map(({ s, e }) => {
    const b = entryBest(e, ex);
    if (!b) return null;
    const y = ex.format === 'wr' && b.w ? +e1rm(b.w, b.r).toFixed(1) : b.r;
    return { x: parseLocal(s.start), y, color: LOC_COLORS[s.location], label: `${fmtShort(s.start)} ${s.location}` };
  }).filter(Boolean);
  const list = rows.map(({ s, e }) => {
    const b = isLift(ex) ? entryBest(e, ex) : null;
    const est = b && ex.format === 'wr' && b.w ? `<span class="muted small">est. 1RM ${fmtKg(+e1rm(b.w, b.r).toFixed(1))}</span>` : '';
    const rir = [...e.sets].reverse().find(x => x.rir != null);
    return `<div class="hrow"><div class="hhead"><b>${fmtDate(s.start)}</b>${locBadge(s.location)}</div>
      <div class="small">${e.sets.map(x => fmtSet(x, ex)).join(' · ')}</div>
      <div class="hmeta">${est}${rir ? `<span class="muted small">${rir.rir === 3 ? '3+' : rir.rir} left</span>` : ''}</div></div>`;
  }).join('');
  const tab = ui.histTab === 'history' ? 'history' : 'records';
  const seg = `<div class="seg">${[['records', 'Records'], ['history', 'History']].map(([k, l]) => `<button class="${tab === k ? 'on' : ''}" data-act="histTab" data-k="${k}">${l}</button>`).join('')}</div>`;
  const head = `<div class="modal" data-act="closeHist"><div class="sheet hist" data-act="noop">
    <div class="sheethead"><b class="grow">${esc(ex.name)}</b><button class="btn small" data-act="closeHist">Close</button></div>
    <div class="sheetbody">${seg}`;
  if (tab === 'records') return `${head}${recordsHtml(ex)}</div></div></div>`;
  return `${head}
      ${pts.length > 1 ? lineChart([{ name: ex.name, color: 'var(--muted)', points: pts }], { yLabel: ex.format === 'wr' ? 'est. 1RM' : 'best reps', height: 140 }) + legend(LOCS.map(l => [l, LOC_COLORS[l]])) : ''}
      <h3>Last ${rows.length} session${rows.length === 1 ? '' : 's'}</h3>
      ${list || '<p class="muted">No history yet.</p>'}
      <button class="btn ghost wide" data-act="histToProgress" data-id="${ex.id}">Full chart in Progress</button>
    </div></div></div>`;
}

// ---------- set records ----------
// Weighted lifts: heaviest weight lifted for AT LEAST n reps (so more reps never shows a heavier weight),
// per side for left/right exercises. Reps-only: most reps in one set. Hold: longest. Distance: farthest.
// Main sets only (drop sets are not counted). Imported Hevy sessions count too.
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const recDate = iso => { const d = parseLocal(iso); return `${d.getDate()} ${MON[d.getMonth()]} ${d.getFullYear()}`; };

function computeRecords(ex, sessions) {
  const sets = [];
  for (const s of sessions) {
    if (s.status !== 'done') continue;
    const e = s.entries.find(x => x.exId === ex.id);
    if (e) for (const st of e.sets) sets.push({ ...st, date: s.start });
  }
  const two = ex.unilateral || ex.perSide;
  const sidesList = two ? [['R', 'Right'], ['L', 'Left']] : [['', '']];
  const repsFor = (st, k) => (k === 'R' ? st.rR ?? st.r : k === 'L' ? st.rL ?? st.r : st.r);
  // pick: the best value, and the earliest date it was reached
  const best = (cands, val) => cands.reduce((b, c) => (!b || val(c) > val(b) || (val(c) === val(b) && c.date < b.date) ? c : b), null);
  if (ex.format === 'wr' && sets.some(st => st.w > 0)) {
    const per = sidesList.map(([k]) => sets.filter(st => st.w > 0 && repsFor(st, k) > 0).map(st => ({ w: st.w, n: repsFor(st, k), date: st.date })));
    const maxN = Math.min(20, Math.max(0, ...per.flat().map(x => x.n)));
    const rows = [];
    for (let n = 1; n <= maxN; n++) {
      rows.push({ reps: n, cells: per.map(list => { const b = best(list.filter(x => x.n >= n), x => x.w); return b ? { value: b.w, date: b.date } : null; }) });
    }
    return { type: 'weight', sides: sidesList.map(([, l]) => l), rows };
  }
  const field = ex.format === 'hold' ? 'sec' : ex.format === 'dist' ? 'm' : 'r';
  const valFor = (st, k) => (k === 'R' ? st[field + 'R'] ?? st[field] : k === 'L' ? st[field + 'L'] ?? st[field] : st[field]);
  const cells = sidesList.map(([k]) => {
    const b = best(sets.filter(st => valFor(st, k) > 0), st => valFor(st, k));
    return b ? { value: valFor(b, k), date: b.date } : null;
  });
  return { type: field === 'sec' ? 'hold' : field === 'm' ? 'dist' : 'reps', sides: sidesList.map(([, l]) => l), cells };
}

function recordsHtml(ex) {
  const rec = computeRecords(ex, S.sessions);
  const two = rec.sides.length === 2;
  const cell = (c, unit) => (c ? `<td class="kg">${unit(c.value)}<small>${recDate(c.date)}</small></td>` : '<td class="kg">–</td>');
  if (rec.type === 'weight') {
    if (!rec.rows.length) return '<p class="muted">No sets with weight yet.</p>';
    const kg = v => `${fmtKg(v)} ${unitW(ex)}`;
    return `<p class="hint">Heaviest weight you lifted for at least this many reps${two ? ', per side' : ''}.</p>
      <table class="rec"><thead><tr><th>Reps</th>${two ? '<th>Right</th><th>Left</th>' : '<th>Best</th>'}</tr></thead>
      <tbody>${rec.rows.map(r => `<tr><td class="r">${r.reps}</td>${r.cells.map(c => cell(c, kg)).join('')}</tr>`).join('')}</tbody></table>`;
  }
  if (!rec.cells.some(Boolean)) return '<p class="muted">No sets yet.</p>';
  const label = { reps: 'Most reps in one set', hold: 'Longest hold', dist: 'Farthest' }[rec.type];
  const unit = { reps: v => `${v} reps`, hold: v => fmtDur(v), dist: v => `${v} m` }[rec.type];
  return `<p class="hint">${label}${two ? ', per side' : ''}.</p>
    <table class="rec"><thead><tr>${two ? '<th>Right</th><th>Left</th>' : '<th>Best</th>'}</tr></thead>
    <tbody><tr>${rec.cells.map(c => cell(c, unit)).join('')}</tr></tbody></table>`;
}

// ---------- WORKOUT (active or editing) ----------
routes.workout = function workout(id) {
  const s = S.sessions.find(x => x.id === id);
  if (!s) return `<p>Session not found.</p>`;
  const editing = s.status === 'done';
  const cards = s.entries.map((e, ei) => entryCard(s, e, ei)).join('');
  return `
  <header class="top"><button class="back" data-act="back" data-h="#/" aria-label="Back">${BACK}</button><h1>${editing ? 'Edit session' : 'Session'}</h1><span class="right">${locBadge(s.location)}</span></header>
  <p class="muted small ctxline">${fmtDate(s.start)} · ${fmtTime(s.start)}${s.sleep != null ? ` · sleep ${s.sleep >= 8 ? '8+' : s.sleep <= 4 ? '≤4' : s.sleep} h` : ''}</p>
  ${cards}
  <div class="actions"><button class="btn add" data-act="openPicker" data-mode="session" data-id="${s.id}">+ Add exercise</button></div>
  <div class="sticky row2">
    ${editing ? `<button class="btn primary wide" data-act="saveEdit" data-id="${s.id}">Save</button>` : `<button class="btn ghost" data-act="discard" data-id="${s.id}">Discard</button><button class="btn primary wide" data-act="finish" data-id="${s.id}">Finish</button>`}
  </div>
  ${pickerHtml()}${histHtml()}`;
};

// Rest is chosen per exercise (1:00 / 1:30 / 2:00 / 3:00 / Custom), 2:00 when not changed, and remembered per exercise.
// It is not measured from the ✓ taps: that included the set itself and late taps, so it was not accurate.
const DEFAULT_REST = 120;
const REST_CHOICES = [60, 90, 120, 180];
function restRow(e, ei, ex) {
  const rest = e.rest ?? DEFAULT_REST;
  const preset = REST_CHOICES.includes(rest);
  const opts = [...REST_CHOICES.map(v => [v, fmtDur(v)]), ['custom', preset ? 'Custom' : fmtDur(rest)]];
  const note = e.restFrom === 'last' && rest === ex.rest ? 'Same as last time' : e.rest == null || (e.restFrom !== 'last' && rest === DEFAULT_REST) ? `Default ${fmtDur(DEFAULT_REST)} · tap to change` : '';
  const custom = ui.restCustom === ei ? `<input class="restin" inputmode="numeric" data-e="${ei}" data-f="rest" placeholder="230 = 2:30" value="${preset ? '' : fmtDur(rest)}">` : '';
  return `<div class="restrow"><span class="lbl">Rest</span>${chips(`rest:${ei}`, opts, preset ? rest : 'custom').replace('class="chips"', 'class="chips rest"')}</div>${custom}${note ? `<div class="restnote">${note}</div>` : ''}`;
}

function setDefaults(s, e, si) {
  // Target (or last session's matching set), overridden by whatever the previous set actually used.
  const ex = exById(e.exId);
  const t = e.target;
  const KEYS = ['w', 'r', 'rL', 'rR', 'sec', 'secL', 'secR', 'm'];
  let d = {};
  if (t && t.kind === 'rec') {
    const r = t.repsBySet ? t.repsBySet[Math.min(si, t.repsBySet.length - 1)] : t.reps;
    d = { w: t.weight, r };
    if (sides(ex)) { d.rL = r; d.rR = r; }
  } else if (t && t.kind === 'last' && t.last) {
    const ls = t.last.sets[Math.min(si, t.last.sets.length - 1)];
    KEYS.forEach(k => { if (ls[k] != null) d[k] = ls[k]; });
  }
  // Weight follows what was actually used on the previous set; reps keep the per-set target.
  const prev = e.sets[si - 1];
  if (prev) {
    const keep = t && t.kind === 'rec' ? ['w', 'sec', 'secL', 'secR', 'm'] : KEYS;
    keep.forEach(k => { if (prev[k] != null) d[k] = prev[k]; });
  }
  return d;
}

function entryCard(s, e, ei) {
  const ex = exById(e.exId);
  if (!ex) return '';
  const t = e.target;
  const why = ui.openWhy['w' + ei];
  const head = `<div class="exhead"><span class="num">${ei + 1}</span>${exName(ex)}
    <span class="tools"><button class="icon" data-act="emv" data-i="${ei}" data-d="-1" aria-label="Move up">${UP}</button><button class="icon" data-act="emv" data-i="${ei}" data-d="1" aria-label="Move down">${DOWN}</button><button class="icon" data-act="erm" data-i="${ei}" aria-label="Remove">${XX}</button></span></div>`;
  const tline = t && t.kind === 'rec'
    ? `<div class="target">Target ${fmtTarget(t, ex)} <button class="link" data-act="why" data-k="w${ei}">${why ? 'Hide' : 'Why?'}</button></div>${why ? `<ul class="why">${t.reasons.map(r => `<li>${esc(r)}</li>`).join('')}</ul>` : ''}`
    : t && t.kind === 'last' ? `<div class="muted small">${esc(lastText(t.last, ex))}</div>` : '';
  const cols = ex.format === 'hold' ? (sides(ex) ? ['R sec', 'L sec'] : ['sec'])
    : ex.format === 'dist' ? ['m']
    : [...(ex.format === 'wr' ? [unitW(ex)] : []), ...(sides(ex) ? ['R reps', 'L reps'] : ['reps'])];
  const fields = ex.format === 'hold' ? (sides(ex) ? ['secR', 'secL'] : ['sec'])
    : ex.format === 'dist' ? ['m']
    : [...(ex.format === 'wr' ? ['w'] : []), ...(sides(ex) ? ['rR', 'rL'] : ['r'])];
  const pbs = livePbs(s, e, ex);
  const rows = e.sets.map((st, si) => {
    const d = setDefaults(s, e, si);
    const inputs = fields.map(f => `<input inputmode="decimal" data-e="${ei}" data-s="${si}" data-f="${f}" value="${st[f] ?? ''}" placeholder="${d[f] ?? ''}">`).join('');
    const dropFields = sides(ex) ? [['w', 'kg'], ['rR', 'R reps'], ['rL', 'L reps']] : [['w', 'kg'], ['r', 'reps']];
    const drops = (st.drop || []).map((dp, di) => `<div class="setrow drop dcols${dropFields.length}"><span class="sn">↳</span>${dropFields.map(([f, ph]) => `<input inputmode="decimal" data-e="${ei}" data-s="${si}" data-d="${di}" data-f="${f}" value="${dp[f] ?? ''}" placeholder="${ph}">`).join('')}<button class="icon" data-act="rmDrop" data-e="${ei}" data-s="${si}" data-d="${di}" aria-label="Remove drop">${XX}</button></div>`).join('');
    return `<div class="setrow cols${fields.length}${pbs[si] ? ' pb' : ''}"><span class="sn">${si + 1}</span>${inputs}<button class="done ${st.doneAt ? 'on' : ''}" data-act="done" data-e="${ei}" data-s="${si}" aria-label="Set done">${icon('check', 18, 2.6)}</button></div>
      ${pbs[si] ? `<div class="pbnote"><span class="badge">PB</span> ${pbs[si]}</div>` : ''}
      ${drops}
      <div class="setmeta"><span></span>
        <span>${ex.format === 'wr' ? `<button class="link small" data-act="addDrop" data-e="${ei}" data-s="${si}">+ drop</button>` : ''}<button class="link small" data-act="rmSet" data-e="${ei}" data-s="${si}">remove</button></span></div>`;
  }).join('');
  const lastDone = [...e.sets].reverse().find(x => x.doneAt);
  const rir = isLift(ex) && lastDone ? `<div class="rir"><span class="muted small">Reps left in the tank (last set)</span>${chips(`rir:${ei}`, [[0, '0'], [1, '1'], [2, '2'], [3, '3+']], lastDone.rir)}</div>` : '';
  return `<div class="card ex">${head}${tline}
    ${restRow(e, ei, ex)}
    <div class="sethead cols${fields.length}"><span>#</span>${cols.map(c => `<span>${c}</span>`).join('')}<span></span></div>
    ${rows}
    <div class="actions tight"><button class="btn add small" data-act="addSet" data-e="${ei}">+ Set</button></div>
    ${rir}
    <textarea data-e="${ei}" data-f="note" placeholder="Note" rows="1">${esc(e.note || '')}</textarea>
  </div>`;
}

// ---------- SESSION DETAIL ----------
routes.session = function session(id) {
  const s = S.sessions.find(x => x.id === id);
  if (!s) return `<p>Session not found.</p>`;
  const dur = s.end ? (parseLocal(s.end) - parseLocal(s.start)) / 1000 : null;
  const body = s.entries.map(e => {
    const ex = exById(e.exId);
    if (!ex) return '';
    const t = e.target;
    let verdict = '';
    if (t && t.kind === 'rec' && isLift(ex)) {
      const { hit } = targetHits(e, ex); // one rule for the session page, the line after Finish and PB logic
      verdict = `<div class="verdict ${hit >= t.sets ? 'good' : hit ? 'mid' : 'bad'}">Target ${fmtTarget(t, ex)} · ${hit}/${t.sets} sets hit</div>`;
    }
    return `<div class="card ex"><div class="exhead">${exName(ex)}</div>${e.rest != null ? `<div class="restline">Rest ${fmtDur(e.rest)}</div>` : ''}${verdict}
      <ol class="sets">${e.sets.map((x, i) => `<li>${fmtSet(x, ex)}${x.rir != null ? ` <span class="muted small">· ${x.rir === 3 ? '3+' : x.rir} left</span>` : ''}${x.rpe != null ? ` <span class="muted small">· RPE ${x.rpe}</span>` : ''}</li>`).join('')}</ol>
      ${e.note ? `<p class="note">${esc(e.note)}</p>` : ''}</div>`;
  }).join('');
  return `
  <header class="top"><button class="back" data-act="back" data-h="#/history" aria-label="Back">${BACK}</button><h1>${fmtDate(s.start)}</h1></header>
  ${ui.justFinished === s.id ? ackHtml(s, dur) : ''}
  <section class="card">
    <label>Location</label>${chips(`sloc:${s.id}`, LOCS.map(l => [l, l]), s.location)}
    <p class="muted small">${fmtTime(s.start)}${dur ? ` · ${fmtDur(dur)}` : ''}${s.sleep != null ? ` · sleep ${s.sleep >= 8 ? '8+' : s.sleep} h` : ''}${s.source === 'hevy' ? ' · imported from Hevy' : ''}</p>
  </section>
  ${musclesCard([s], 'Muscles worked', [1, 2, 3], 'sets this session')}
  ${body}
  ${photoBlock(s.id)}
  <div class="sessactions"><button class="btn wide" data-act="goto" data-h="#/workout/${s.id}">Edit sets</button><button class="dellink" data-act="delSession" data-id="${s.id}">Delete session</button></div>
  ${histHtml()}${photoViewer()}`;
};

// ---------- optional photo (one per session or run; a small extra, never the main thing) ----------
const CAM = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>';
const photoOf = id => S.photos.find(p => p.id === id);
const camMark = id => (photoOf(id) ? `<span class="cammark" title="Photo">${CAM}</span>` : '');
const photoInput = id => `<input type="file" accept="image/*" data-photo-for="${id}" hidden>`;
function photoBlock(id) {
  const p = photoOf(id);
  return p ? `<div class="moment"><button class="momentimg" data-act="viewPhoto" data-id="${id}" aria-label="Open photo"><img src="${p.data}" alt=""></button></div>`
    : `<div class="momentadd"><label class="momentbtn">${CAM}<span>Add photo</span>${photoInput(id)}</label></div>`;
}
function photoViewer() {
  const id = ui.photoView, p = id && photoOf(id);
  if (!p) return '';
  return `<div class="viewer"><button class="x" data-act="closePhoto" aria-label="Close">×</button><img src="${p.data}" alt="">
    <div class="va"><label class="btn wide">Change photo${photoInput(id)}</label><button class="btn danger wide" data-act="removePhoto" data-id="${id}">Remove photo</button></div></div>`;
}
// Shrink on the phone (longest side 1080 px, JPEG) so a photo is ~100–150 KB and the backup stays small.
async function shrinkPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const k = Math.min(1, 1080 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.75);
  } finally { URL.revokeObjectURL(url); }
}
document.addEventListener('change', async ev => {
  const el = ev.target;
  if (!el.dataset || !el.dataset.photoFor || !el.files || !el.files[0]) return;
  try {
    const data = await shrinkPhoto(el.files[0]);
    await save('photos', { id: el.dataset.photoFor, data, at: nowIso() });
    toast('Photo saved'); rerender();
  } catch (e) { tell('Could not read this photo.'); }
});
const photosSize = () => S.photos.reduce((a, p) => a + Math.round((p.data.length - p.data.indexOf(',') - 1) * 3 / 4), 0);

// Positive line above the muscle map, only right after Finish; personal bests get their own card.
const setText = (st, ex) => setsLine({ sets: [st] }, ex);
function ackHtml(s, dur) {
  const v = s.program?.deload ? { kind: 'good', title: 'Deload done. Lighter on purpose.', bests: [] } : sessionVerdict(s, recSessions(), exById);
  const n = s.entries.length;
  const sets = s.entries.reduce((a, e) => { const ex = exById(e.exId); return a + (ex ? workingSets(e, ex).length : 0); }, 0);
  const mins = dur >= 60 ? Math.round(dur / 60) : null;
  // What changed against the previous best: "+2.5 kg", or "+1 rep" at the same weight.
  const gain = b => {
    const w = b.set.w || 0, pw = b.prev.set.w || 0;
    if (w > pw) return `+${fmtKg(+(w - pw).toFixed(2))} kg`;
    const d = repsOf(b.set, b.ex) - repsOf(b.prev.set, b.ex);
    return d > 0 ? `+${d} rep${d === 1 ? '' : 's'}` : '';
  };
  const card = v.bests.length ? `<section class="card pbcard"><div class="pbhead"><span class="medal">PB</span>${v.bests.length === 1 ? 'Personal best' : `${v.bests.length} personal bests`}</div>
    ${v.bests.map(b => { const g = gain(b); return `<div class="pbrow">${g ? `<span class="up">${g}</span>` : ''}<div class="n">${icon('trophy', 16)}${esc(b.name)}</div><div class="v">${esc(setText(b.set, b.ex))}</div><div class="was">was ${esc(setText(b.prev.set, b.ex))} · ${fmtShort(b.prev.date)}</div></div>`; }).join('')}
  </section>` : '';
  const stat = (v2, l) => `<div><b>${v2}</b><span>${l}</span></div>`;
  return `<div class="ack" data-kind="${v.kind}"><div class="ic">${icon(v.bests.length ? 'trophy' : 'check', 34, 2)}</div><div class="big">${v.title}</div>
    <div class="stats">${stat(n, `exercise${n === 1 ? '' : 's'}`)}${stat(sets, `set${sets === 1 ? '' : 's'}`)}${mins != null ? stat(`${mins}<small>m</small>`, 'time') : ''}</div></div>${card}`;
}

// Personal bests among the sets marked done in a running session: { setIndex: note }.
function livePbs(s, e, ex) {
  if (!isLift(ex) || s.program?.deload) return {};
  const prev = bestBefore(ex, recSessions(), s);
  const done = e.sets.map((st, i) => [st, i]).filter(([st]) => st.doneAt);
  const out = {};
  let ref = prev;
  for (const k of pbSets(done.map(([st]) => st), ex, prev)) {
    const [st, i] = done[k], w = st.w || 0, r = repsOf(st, ex);
    out[i] = w > ref.w ? `heaviest ever (was ${fmtKg(ref.w)} kg)` : w ? `most reps at ${fmtKg(w)} kg (was ${ref.r})` : `most reps (was ${ref.r})`;
    ref = { w, r };
  }
  return out;
}

// ---------- muscle map card ----------
// A set counts when it was done: reps, a hold (seconds) or a distance.
const countSets = countedSets; // shared with Overview so both count sets the same way
function musclesCard(sessions, title, thresholds, unit, extra = '') {
  const vol = muscleVolume(sessions, exById, countSets);
  const total = Object.values(vol).reduce((a, b) => a + b, 0);
  const view = ui.mview || 'front';
  return `<section class="card"><h3>${title}</h3>${extra}
    ${chips('mview', [['front', 'Front'], ['back', 'Back']], view)}
    ${total ? muscleFigure(vol, view, thresholds) + shadeLegend(thresholds, unit) : '<p class="muted small">No lifting sets yet.</p>'}
  </section>`;
}

// ---------- HISTORY ----------
routes.history = function history() {
  const f = ui.histFilter;
  return `<header class="top"><h1>History</h1></header>
  ${seg('histFilter', [['all', 'All'], ['lift', 'Sessions'], ['run', 'Cardio']], f)}
  ${activityList(500, f)}`;
};
routes.history.tab = 'history';

// ---------- RUN ----------
// Pace vs the last 5 runs of the same type, before this one. Positive only: null unless at least 1 s/km faster.
// One rule for the live hint on the form and the line on Run saved.
function fasterThan(r, runs) {
  if (!(r.distKm > 0 && r.durSec > 0)) return null;
  const prev = runs.filter(x => x.id !== r.id && x.type === r.type && x.distKm > 0 && x.durSec > 0 && x.date < r.date).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 5);
  if (!prev.length) return null;
  const avg = prev.reduce((a, x) => a + x.durSec / x.distKm, 0) / prev.length;
  const sec = Math.round(avg - r.durSec / r.distKm);
  return avg - r.durSec / r.distKm >= 1 ? { sec, n: prev.length, text: `than your last ${prev.length} ${r.type.toLowerCase()} run${prev.length === 1 ? '' : 's'}` } : null;
}
const RPE_WORD = { 1: 'Very easy', 2: 'Easy', 3: 'Easy', 4: 'Moderate', 5: 'Moderate', 6: 'Somewhat hard', 7: 'Hard', 8: 'Hard', 9: 'Very hard', 10: 'All out' };
const runCap = r => `${r.type === 'Race' || r.type === 'Treadmill' ? r.type.toUpperCase() : `${r.type.toUpperCase()} RUN`}${r.location ? ` · ${r.location.toUpperCase()}` : ''}`;
const runWhen = iso => { const d = parseLocal(iso); return `${DAY3[d.getDay()]} ${d.getDate()} ${MON3[d.getMonth()]} · ${fmtTime(iso)}`; };
// The decorative run line (not GPS data): a dotted grey line while empty, a blue line with a pulsing end once filled.
function runLineSvg(anim) {
  const d = 'M0 44 C40 42 62 20 104 24 S176 46 216 32 S296 8 344 14';
  return `<svg class="rline" viewBox="0 0 350 58" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="rlg" x1="0" x2="1"><stop offset="0" stop-color="#6EA8FE" stop-opacity="0"/><stop offset=".55" stop-color="#6EA8FE" stop-opacity=".55"/><stop offset="1" stop-color="#9CC2FF"/></linearGradient>
    <linearGradient id="rla" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#6EA8FE" stop-opacity=".16"/><stop offset="1" stop-color="#6EA8FE" stop-opacity="0"/></linearGradient></defs>
    <path class="idle" d="${d}" fill="none" stroke="#262C33" stroke-width="2.5" stroke-dasharray="2 7" stroke-linecap="round"/>
    <g class="live"><path d="${d} L344 58 L0 58Z" fill="url(#rla)"/><path class="${anim ? 'a-draw' : ''}" d="${d}" fill="none" stroke="url(#rlg)" stroke-width="3" stroke-linecap="round"/>
    <circle class="${anim ? 'a-pulse' : ''}" cx="344" cy="14" r="5" fill="#9CC2FF"/><circle cx="344" cy="14" r="4.5" fill="#DCE8FF" stroke="#6EA8FE" stroke-width="2"/></g></svg>`;
}
const runHint = r => {
  if (!(r.distKm > 0 && r.durSec > 0)) return '<div class="rhint wait" id="rhint">Type distance and time. Your pace shows up here.</div>';
  const f = fasterThan(r, S.runs);
  return f ? `<div class="rhint" id="rhint">${icon('faster', 20, 2.4)}<span><b>${f.sec} s/km faster</b> ${esc(f.text)}</span></div>` : '<div id="rhint"></div>';
};
const rpeBar = sel => `<div class="chips rpe">${Array.from({ length: 10 }, (_, i) => {
  const n = i + 1, on = sel === n, fill = sel && n < sel;
  return `<button class="chip ${on ? 'on' : ''} ${fill ? 'fill' : ''}" ${fill ? `style="background:rgba(110,168,254,${(0.1 + 0.05 * n).toFixed(2)})"` : ''} data-act="chip" data-name="rrpe" data-val="${n}">${n}</button>`;
}).join('')}</div><p class="rpeword ${sel ? 'on' : ''}">${sel ? `${sel} · ${RPE_WORD[sel]}` : 'Tap how hard it felt'}</p>`;

routes.run = function run(id) {
  const isNew = id === 'new';
  let r;
  if (isNew) r = ui.runDraft || (ui.runDraft = { id: uid(), date: nowIso(), sport: 'run', type: 'Easy', distKm: null, durSec: null, avgHr: null, rpe: null, location: null, sleep: null, notes: '', raceName: '', setting: null, dist: null });
  else if (ui.runEdit && ui.runEdit.id === id) r = ui.runEdit;
  else { const found = S.runs.find(x => x.id === id) || S.activities.find(x => x.id === id); r = found ? { ...found } : null; }
  if (!r) return `<p>Run not found.</p>`;
  ui.runEdit = r;
  if (r.sport && r.sport !== 'run') return activityForm(r, isNew);
  // The line draws once when the form opens filled; later re-renders (chip taps) keep it still.
  const anim = !ui.runAnimated; ui.runAnimated = true;
  const filled = r.distKm > 0 && r.durSec > 0;
  const saveBtn = `<button class="btn primary wide" data-act="saveRun" ${filled ? '' : 'disabled'}>${filled ? 'Save' : 'Add distance and time'}</button>`;
  return `<div class="run-theme">
  <header class="top"><button class="back" data-act="back" data-h="${isNew ? '#/' : '#/history'}" aria-label="Back">${BACK}</button><h1>${isNew ? 'Log run' : 'Run'}</h1></header>
  ${isNew ? sportSeg(r) : ''}
  <section class="rhero ${r.distKm > 0 || r.durSec > 0 ? '' : 'idle'}" id="rhero" data-filled="${filled ? '1' : ''}">
    <div class="top2"><span class="rcap" id="rcap">${esc(runCap(r))}</span><span id="rwhen">${runWhen(r.date)}</span></div>
    <div class="dist"><span class="rk rgrad" id="rdist">${r.distKm > 0 ? r.distKm.toFixed(2) : '0.00'}</span><em>km</em></div>
    <div class="two"><div><b id="pace" class="${filled ? '' : 'none'}">${filled ? fmtPace(r.durSec, r.distKm).replace('/km', '') : '–'}</b><span>pace /km</span></div><div><b id="rtime" class="${r.durSec ? '' : 'none'}">${r.durSec ? fmtDur(r.durSec) : '0:00'}</b><span>time</span></div></div>
    ${runLineSvg(anim && filled)}
    ${runHint(r)}
  </section>
  <section class="card form">
    <label>Type</label>${chips('rtype', RUN_TYPES.map(t => [t, t]), r.type)}
    ${r.type === 'Race' ? `<label>Race name</label><input data-run="raceName" value="${esc(r.raceName || '')}" placeholder="e.g. Half marathon">` : ''}
    <div class="grid2">
      <div><label>Distance (km)</label><input class="rfield" inputmode="decimal" data-run="distKm" value="${r.distKm ?? ''}" placeholder="0.00"></div>
      <div><label>Duration (h:mm:ss)</label><input class="rfield" inputmode="numeric" data-run="durSec" value="${r.durSec ? fmtDur(r.durSec) : ''}" placeholder="0:00:00"></div>
    </div>
    <span class="rquick">Quick entry: 4530 = 45:30</span>
    <label>Date & time</label><input type="datetime-local" data-run="date" value="${r.date}">
    <div class="half"><label>Avg HR</label><input inputmode="numeric" data-run="avgHr" value="${r.avgHr ?? ''}" placeholder="bpm"></div>
    <label>Effort</label>${rpeBar(r.rpe)}
    <label>Location</label>${chips('rloc', LOCS.map(l => [l, l]), r.location)}
    <label>Sleep last night (h)</label>${chips('rsleep', SLEEP, r.sleep)}
    <label>Notes</label><textarea data-run="notes" rows="2">${esc(r.notes || '')}</textarea>
  </section>
  ${isNew ? '' : photoBlock(r.id)}
  ${isNew ? `<div class="sticky">${saveBtn}</div>` : `<div class="actions">${saveBtn}</div>`}
  ${isNew ? '' : `<div class="sessactions"><button class="dellink" data-act="delRun" data-id="${r.id}">Delete run</button></div>`}
  </div>${isNew ? '' : photoViewer()}`;
};

// Run · Bike · Swim, on a new entry only (an entry keeps its sport once saved).
const sportSeg = r => `<div class="sportseg">${seg('rsport', [['run', 'Run'], ['bike', 'Bike'], ['swim', 'Swim']], r.sport || 'run')}</div>`;

// Bike or swim: the same blue card and form as a run, with its own fields. Only the time is needed.
function actVals(a) {
  const sp = SPORTS[a.sport];
  const big = a.dist > 0 ? (a.sport === 'swim' ? fmtM(a.dist) : a.dist.toFixed(2)) : a.sport === 'swim' ? '0' : '0.00';
  const rate = actRate(a).replace(/ \/100 m| km\/h/, '');
  return { sp, big, rate, cap: `${actTitle(a).toUpperCase()}${a.location ? ` · ${a.location.toUpperCase()}` : ''}`, any: a.dist > 0 || a.durSec > 0, filled: a.durSec > 0 };
}
function activityForm(a, isNew) {
  const v = actVals(a), sp = v.sp;
  const anim = !ui.runAnimated; ui.runAnimated = true;
  const saveBtn = `<button class="btn primary wide" data-act="saveRun" ${v.filled ? '' : 'disabled'}>${v.filled ? 'Save' : 'Add time'}</button>`;
  return `<div class="run-theme">
  <header class="top"><button class="back" data-act="back" data-h="${isNew ? '#/' : '#/history'}" aria-label="Back">${BACK}</button><h1>${isNew ? `Log ${sp.noun}` : sp.noun[0].toUpperCase() + sp.noun.slice(1)}</h1></header>
  ${isNew ? sportSeg(a) : ''}
  <section class="rhero ${v.any ? '' : 'idle'}" id="rhero" data-filled="${v.filled ? '1' : ''}">
    <div class="top2"><span class="rcap" id="rcap">${esc(v.cap)}</span><span id="rwhen">${runWhen(a.date)}</span></div>
    <div class="dist"><span class="rk rgrad" id="rdist">${v.big}</span><em>${sp.unit}</em></div>
    <div class="two"><div><b id="pace" class="${v.rate ? '' : 'none'}">${v.rate || '–'}</b><span>${sp.rateLbl}</span></div><div><b id="rtime" class="${a.durSec ? '' : 'none'}">${a.durSec ? fmtDur(a.durSec) : '0:00'}</b><span>time</span></div></div>
    ${runLineSvg(anim && v.filled)}
  </section>
  <section class="card form">
    <label>Where</label>${chips('rset', sp.settings.map(s => [s, s]), a.setting)}
    <div class="grid2">
      <div><label>Distance (${sp.unit})</label><input class="rfield" inputmode="${a.sport === 'swim' ? 'numeric' : 'decimal'}" data-run="dist" value="${a.dist ?? ''}" placeholder="optional"></div>
      <div><label>Duration (h:mm:ss)</label><input class="rfield" inputmode="numeric" data-run="durSec" value="${a.durSec ? fmtDur(a.durSec) : ''}" placeholder="0:00:00"></div>
    </div>
    <span class="rquick">Quick entry: 4530 = 45:30</span>
    <label>Date & time</label><input type="datetime-local" data-run="date" value="${a.date}">
    <div class="half"><label>Avg HR</label><input inputmode="numeric" data-run="avgHr" value="${a.avgHr ?? ''}" placeholder="bpm"></div>
    <label>Effort</label>${rpeBar(a.rpe)}
    <label>Location</label>${chips('rloc', LOCS.map(l => [l, l]), a.location)}
    <label>Notes</label><textarea data-run="notes" rows="2">${esc(a.notes || '')}</textarea>
  </section>
  ${isNew ? `<div class="sticky">${saveBtn}</div>` : `<div class="actions">${saveBtn}</div><div class="sessactions"><button class="dellink" data-act="delAct" data-id="${a.id}">Delete ${sp.noun}</button></div>`}
  </div>`;
}
// Draws the decorative line once when the card goes from empty to filled.
function drawLine(hero) {
  const line = hero.querySelector('.live path[stroke]'), dot = hero.querySelector('.live circle');
  [[line, 'a-draw'], [dot, 'a-pulse']].forEach(([el, c]) => { el.classList.remove(c); void el.getBoundingClientRect(); el.classList.add(c); });
}
function updateActHero(a, hero) {
  const $ = id => document.getElementById(id);
  const v = actVals(a), wasFilled = !!hero.dataset.filled;
  hero.classList.toggle('idle', !v.any);
  $('rdist').textContent = v.big;
  const p = $('pace'); p.textContent = v.rate || '–'; p.classList.toggle('none', !v.rate);
  const t = $('rtime'); t.textContent = a.durSec ? fmtDur(a.durSec) : '0:00'; t.classList.toggle('none', !a.durSec);
  $('rcap').textContent = v.cap;
  if (a.date) $('rwhen').textContent = runWhen(a.date);
  if (v.filled && !wasFilled) drawLine(hero);
  hero.dataset.filled = v.filled ? '1' : '';
  const b = document.querySelector('[data-act=saveRun]');
  if (b) { b.disabled = !v.filled; b.textContent = v.filled ? 'Save' : 'Add time'; }
}

// Live update of the hero while typing (no full re-render, so the field keeps focus).
function updateRunHero(r) {
  const $ = id => document.getElementById(id);
  const hero = $('rhero');
  if (!hero) return;
  if (r.sport && r.sport !== 'run') { updateActHero(r, hero); return; }
  const filled = r.distKm > 0 && r.durSec > 0;
  const wasFilled = !!hero.dataset.filled;
  hero.classList.toggle('idle', !(r.distKm > 0 || r.durSec > 0));
  $('rdist').textContent = r.distKm > 0 ? r.distKm.toFixed(2) : '0.00';
  const p = $('pace'); p.textContent = filled ? fmtPace(r.durSec, r.distKm).replace('/km', '') : '–'; p.classList.toggle('none', !filled);
  const t = $('rtime'); t.textContent = r.durSec ? fmtDur(r.durSec) : '0:00'; t.classList.toggle('none', !r.durSec);
  $('rcap').textContent = runCap(r);
  if (r.date) $('rwhen').textContent = runWhen(r.date);
  const oldHint = $('rhint'), hadHint = oldHint && oldHint.classList.contains('rhint') && !oldHint.classList.contains('wait');
  oldHint.outerHTML = runHint(r);
  const h = $('rhint');
  if (!hadHint && h.classList.contains('rhint') && !h.classList.contains('wait')) h.classList.add('a-up');
  if (filled && !wasFilled) drawLine(hero); // empty → filled: draw the line once
  hero.dataset.filled = filled ? '1' : '';
  const b = document.querySelector('[data-act=saveRun]');
  if (b) { b.disabled = !filled; b.textContent = filled ? 'Save' : 'Add distance and time'; }
}

// ---------- RUN SAVED (summary right after logging a new run) ----------
routes.rundone = function rundone(id) {
  const r = S.runs.find(x => x.id === id);
  if (!r) return routes['']();
  const v = runVerdict(r, S.runs);
  const name = r.type === 'Race' && r.raceName ? esc(r.raceName) : '';
  // This week (Mon–Sun) by day, and this month.
  const wk = weekKey(r.date), d0 = parseLocal(wk);
  const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(d0); d.setDate(d.getDate() + i); return isoDate(d); });
  const kmOn = day => S.runs.filter(x => x.date.slice(0, 10) === day).reduce((a, x) => a + (x.distKm || 0), 0);
  const perDay = days.map(kmOn), wkKm = perDay.reduce((a, b) => a + b, 0);
  const month = r.date.slice(0, 7), monKm = S.runs.filter(x => x.date.slice(0, 7) === month).reduce((a, x) => a + (x.distKm || 0), 0);
  const monName = MONTHS_FULL[parseLocal(r.date).getMonth()];
  const maxD = Math.max(...perDay, 1), today = r.date.slice(0, 10);
  const bars = days.map((d, i) => `<div class="db ${d === today ? 'on' : ''} ${perDay[i] ? 'has' : ''}"><i class="a-grow" style="height:${Math.max(4, perDay[i] / maxD * 50).toFixed(0)}px;animation-delay:${(0.9 + i * 0.05).toFixed(2)}s"></i><span>${'MTWTFSS'[i]}</span></div>`).join('');
  const f = fasterThan(r, S.runs);
  const race = [...S.races].filter(x => x.date >= today && !x.resultSec).sort((a, b) => (a.date < b.date ? -1 : 1))[0];
  const tile = (val, unit, label, delay) => `<div class="a-up" style="animation-delay:${delay}s"><b>${val}${unit ? `<small>${unit}</small>` : ''}</b><span>${label}</span></div>`;
  const tiles = [tile(fmtDur(r.durSec), '', 'Time', 0.55), tile(fmtPace(r.durSec, r.distKm).replace('/km', ''), ' /km', 'Pace', 0.62)];
  if (r.avgHr) tiles.push(tile(r.avgHr, '', 'Avg HR', 0.69));
  if (r.rpe) tiles.push(tile(r.rpe, ' /10', 'Effort', 0.76));
  const extra = r.sleep != null ? `Sleep ${r.sleep >= 8 ? '8+' : r.sleep <= 4 ? '≤4' : r.sleep} h` : '';
  return `<div class="run-theme rundone">
  <header class="top"><button class="back" data-act="back" data-h="#/" aria-label="Close">${icon('x', 18, 2.2)}</button><h1></h1><span class="right">${runWhen(r.date)}</span></header>
  <div class="runhero">
    <div class="rcap a-up">${esc(runCap(r))}${name ? ` · ${name.toUpperCase()}` : ''}</div>
    <div class="km a-rise" style="animation-delay:.1s"><span class="rk rgrad">${r.distKm.toFixed(2)}</span><span>km</span></div>
    ${runLineSvg(true)}
    <div class="ack a-up" data-kind="${v.kind}" style="animation-delay:.5s"><div class="big">${v.title}</div></div>
  </div>
  <div class="stats tiles">${tiles.join('')}</div>
  ${f ? `<div class="faster a-up" style="animation-delay:.85s">${icon('faster', 20, 2.4)}<span><b>${f.sec} s/km faster</b> ${esc(f.text)}</span></div>` : ''}
  <section class="card weekrun"><div class="wkhead"><b>${fmtKm(wkKm)} km</b><span>this week</span><span class="mon">${monName} <b>${fmtKm(monKm)} km</b></span></div><div class="daybars">${bars}</div></section>
  ${race ? `<div class="card race"><div class="big">${daysBetween(today, race.date)}</div><div><b>days to ${esc(race.name)}</b><span class="muted">${fmtDate(race.date)} · ${race.distKm} km</span></div></div>` : ''}
  ${extra ? `<p class="extra">${extra}</p>` : ''}
  ${photoBlock(r.id)}
  <div class="actions"><button class="btn primary wide" data-act="runDone">Done</button></div></div>${photoViewer()}`;
};

// ---------- PROGRESS → OVERVIEW (this period vs the one before) ----------
function overviewHtml() {
  const days = ui.ovDays === 90 ? 90 : 30;
  const { windows: w, cur, prev } = overview(S.sessions, S.runs, exById, today(), days, S.activities);
  const range = ([a, b]) => `${fmtShort(a)} – ${fmtShort(b)}`;
  const hm = sec => { if (sec == null) return '–'; const m = Math.round(sec / 60), h = Math.floor(m / 60); return h ? `${h}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`; };
  // Change vs the period before: up in colour, down neutral grey (never red).
  const delta = (d, fmt = v => v) => (d > 0 ? `<em class="up" data-d="${d}">+${fmt(d)}</em>` : d < 0 ? `<em data-d="${d}">−${fmt(-d)}</em>` : '<em data-d="0">no change</em>');
  const kpi = (val, label, d) => `<div><b>${val}</b><span>${label}</span>${d}</div>`;
  const km1 = v => +v.toFixed(1);
  const paceD = cur.easyPace != null && prev.easyPace != null ? Math.round(prev.easyPace - cur.easyPace) : null;
  const paceTxt = paceD == null ? '' : paceD > 0 ? `<em class="up" data-d="${paceD}">${paceD} s faster</em>` : paceD < 0 ? `<em data-d="${paceD}">${-paceD} s slower</em>` : '<em data-d="0">no change</em>';
  const locBar = loc => {
    const total = Object.values(loc).reduce((a, b) => a + b, 0);
    return `<div class="bar">${total ? LOCS.filter(l => loc[l]).map(l => `<i style="width:${(loc[l] / total * 100).toFixed(1)}%;background:${LOC_COLORS[l]}" title="${l} ${loc[l]}"></i>`).join('') : ''}</div>`;
  };
  const max = Math.max(1, ...GROUPS_SHOWN.flatMap(g => [cur.groups[g], prev.groups[g]]));
  return `
  ${chips('ovDays', [[30, '1 month'], [90, '3 months']], days).replace('class="chips"', 'class="chips center"')}
  <p class="ovsub">${range(w.cur)} vs ${range(w.prev)}</p>
  <section class="card ov-where"><h3>Where you trained</h3>
    <div class="loc">
      <span class="lb">Now</span>${locBar(cur.loc)}<span></span><span class="tx" data-k="cur">${whereLabel(cur.loc)}</span>
      <span class="lb">Before</span>${locBar(prev.loc)}<span></span><span class="tx" data-k="prev">${whereLabel(prev.loc)}</span>
    </div>
    <div class="loclegend">${LOCS.map(l => `<span><i style="background:${LOC_COLORS[l]}"></i>${l}</span>`).join('')}</div>
  </section>
  <section class="card ov-lift"><h3>Lifting</h3>
    <div class="kpi">${kpi(cur.sessions, 'sessions', delta(cur.sessions - prev.sessions))}${kpi(cur.liftSets, 'working sets', delta(cur.liftSets - prev.liftSets))}${kpi(hm(cur.timeSec), 'time', cur.timeSec == null && prev.timeSec == null ? '' : delta(Math.round(((cur.timeSec || 0) - (prev.timeSec || 0)) / 60) * 60, hm))}</div>
  </section>
  <section class="card ov-run run-theme"><h3>Running</h3>
    <div class="kpi">${kpi(cur.runs, 'runs', delta(cur.runs - prev.runs))}${kpi(km1(cur.km), 'km', delta(km1(cur.km - prev.km)))}${kpi(cur.easyPace == null ? '–' : fmtDur(cur.easyPace), 'easy pace /km', paceTxt)}</div>
  </section>
  ${cur.bikes + cur.swims + prev.bikes + prev.swims ? `<section class="card ov-act run-theme"><h3>Bike and swim</h3>
    <div class="kpi">${kpi(cur.bikes, `bike ride${cur.bikes === 1 ? '' : 's'}`, delta(cur.bikes - prev.bikes))}${kpi(cur.swims, `swim${cur.swims === 1 ? '' : 's'}`, delta(cur.swims - prev.swims))}${kpi(hm(cur.actSec), 'time', delta(Math.round((cur.actSec - prev.actSec) / 60) * 60, hm))}</div>
  </section>` : ''}
  <section class="card ov-groups"><div class="sechd"><h3>Muscle groups</h3><span class="muted small">sets incl. core &amp; mobility</span></div>
    ${GROUPS_SHOWN.map(g => `<div class="mg" data-g="${g}"><span>${g}</span><div class="tr"><i style="width:${(cur.groups[g] / max * 100).toFixed(1)}%"></i><s style="left:${(prev.groups[g] / max * 100).toFixed(1)}%"></s></div><b>${cur.groups[g]}</b></div>`).join('')}
    <div class="mgkey"><span><span class="k1"></span>Now</span><span><span class="k2"></span>Before (${prevTotal(prev)})</span></div>
  </section>`;
}
const prevTotal = st => `${GROUPS_SHOWN.reduce((a, g) => a + st.groups[g], 0)} sets`;

// ---------- PROGRESS ----------
routes.progress = function progress() {
  const usage = {};
  doneSessions().forEach(s => s.entries.forEach(e => { usage[e.exId] = (usage[e.exId] || 0) + 1; }));
  const lifts = S.exercises.filter(e => e.kind !== 'mobility' && usage[e.id]).sort((a, b) => a.name.localeCompare(b.name));
  if (!ui.progEx || !exById(ui.progEx)) ui.progEx = lifts[0]?.id || null;
  const ex = exById(ui.progEx);
  let exBlock = '<p class="muted">Log a few sessions to see progress.</p>';
  if (ex) {
    const pts = [];
    const imb = [];
    const recent = [];
    const weighted = ex.format === 'wr' && doneSessions().some(s => { const e = s.entries.find(x => x.exId === ex.id); return e && heaviestSet(e, ex); });
    const metric = !weighted ? 'reps' : ui.progMetric === 'e1rm' ? 'e1rm' : 'top';
    doneSessions().forEach(s => {
      const e = s.entries.find(x => x.exId === ex.id);
      if (!e) return;
      const b = entryBest(e, ex);
      if (!b) return;
      recent.push({ s, e });
      const top = heaviestSet(e, ex);
      let y, what;
      if (metric === 'top' && top) { y = top.w; what = `${fmtKg(top.w)} ${unitW(ex)} × ${top.r}`; }
      else if (metric === 'e1rm' && b.w) { y = +e1rm(b.w, b.r).toFixed(1); what = `${fmtKg(b.w)} × ${b.r} → 1RM ${fmtKg(y)}`; }
      else if (metric === 'reps') { y = b.r; what = `${b.w ? fmtKg(b.w) + ' × ' : ''}${b.r} reps`; }
      else return;
      pts.push({ x: parseLocal(s.start), y, color: LOC_COLORS[s.location], label: `${fmtShort(s.start)} · ${what}` });
      if (sides(ex)) {
        const ws = workingSets(e, ex).filter(x => x.rL != null && x.rR != null && Math.max(x.rL, x.rR) > 0);
        if (ws.length) {
          const v = ws.reduce((a, x) => a + (x.rR - x.rL) / Math.max(x.rL, x.rR), 0) / ws.length * 100;
          imb.push({ x: parseLocal(s.start), y: +v.toFixed(1), label: `${fmtShort(s.start)}: ${v.toFixed(0)}%` });
        }
      }
    });
    pts.sort((a, b) => a.x - b.x);
    imb.sort((a, b) => a.x - b.x);
    recent.sort((a, b) => (a.s.start < b.s.start ? 1 : -1));
    const ys = pts.map(p => p.y);
    const first = pts[0], last = pts[pts.length - 1];
    const u = metric === 'reps' ? '' : ' kg';
    const yl = metric === 'reps' ? 'best reps' : metric === 'e1rm' ? `est. 1RM (${unitW(ex)})` : `heaviest weight (${unitW(ex)})`;
    const rows = recent.slice(0, 5).map(({ s, e }) => {
      const n = workingSets(e, ex).length;
      const line = ex.format === 'wr' ? esc(setsLine(e, ex)) : e.sets.map(x => fmtSet(x, ex)).join(' · ');
      return `<a class="rs" href="#/session/${s.id}"><span class="d">${fmtShort(s.start)}</span><span class="v">${line}</span><span></span><span class="l">${esc(s.location || '')} · ${n} set${n === 1 ? '' : 's'}</span></a>`;
    }).join('');
    exBlock = `
      ${weighted ? chips('progMetric', [['top', 'Weight'], ['e1rm', 'Est. 1RM']], metric).replace('class="chips"', 'class="chips center"') : ''}
      <div class="stats"><div><b>${ys.length ? fmtKg(Math.max(...ys)) + u : '–'}</b><span>${metric === 'top' ? 'heaviest' : 'best'}</span></div><div><b>${last ? fmtKg(last.y) + u : '–'}</b><span>last</span></div><div><b>${first && last && first.y ? `${last.y >= first.y ? '+' : ''}${Math.round((last.y / first.y - 1) * 100)}%` : '–'}</b><span>since first</span></div></div>
      ${lineChart([{ name: ex.name, color: 'var(--muted)', points: pts }], { yLabel: yl })}
      ${legend(LOCS.map(l => [l, LOC_COLORS[l]]))}
      ${rows ? `<div class="recent"><h3>Recent sessions</h3>${rows}<p class="muted small">Tap a row to open the full session.</p></div>` : ''}
      ${imb.length ? `<h3>Right vs left</h3><p class="muted small">Positive = right stronger. 0% = balanced.</p>${lineChart([{ name: 'imbalance', color: 'var(--accent)', points: imb }], { yLabel: '% difference' })}` : ''}`;
  }

  // Weekly working sets (lifts), last 12 weeks
  const weeks = lastWeeks(12);
  const setsPerWeek = Object.fromEntries(weeks.map(w => [w, 0]));
  doneSessions().forEach(s => {
    const wk = weekKey(s.start);
    s.entries.forEach(e => {
      const x = exById(e.exId);
      if (!isLift(x)) return;
      const n = workingSets(e, x).length;
      if (wk in setsPerWeek) setsPerWeek[wk] += n;
    });
  });
  const kmPerWeek = Object.fromEntries(weeks.map(w => [w, 0]));
  S.runs.forEach(r => { const wk = weekKey(r.date); if (wk in kmPerWeek) kmPerWeek[wk] += r.distKm || 0; });
  // Running is one colour (blue, like the logo). Run type is shown by shape: filled = outdoor, hollow = treadmill, ringed = race.
  // Orange and red are kept for locations only. Treadmill pace is not comparable with outdoor pace, so Outdoor is the default view.
  const paceView = ui.paceView || 'outdoor';
  const paces = S.runs.filter(r => r.distKm > 0 && r.durSec > 0)
    .filter(r => paceView === 'all' || (paceView === 'treadmill' ? r.type === 'Treadmill' : r.type !== 'Treadmill'))
    .map(r => ({ x: parseLocal(r.date), y: r.durSec / r.distKm, color: 'var(--run)', shape: r.type === 'Race' ? 'ring' : r.type === 'Treadmill' ? 'hollow' : 'dot', label: `${fmtShort(r.date)} · ${r.type === 'Race' && r.raceName ? r.raceName : r.type} · ${r.distKm} km · ${fmtPace(r.durSec, r.distKm)}` }));
  const shapesShown = new Set(paces.map(p => p.shape));

  const wkOff = ui.mweek || 0;
  const wkStart = lastWeeks(wkOff + 1)[0];
  const wkSessions = doneSessions().filter(s => weekKey(s.start) === wkStart);
  const muscleBlock = musclesCard(wkSessions, 'Muscles', [3, 6, 9], 'sets', chips('mweek', [[0, 'This week'], [1, 'Last week']], wkOff) + `<p class="muted small">Week of ${fmtShort(wkStart)} · ${wkSessions.length} session${wkSessions.length === 1 ? '' : 's'}</p>`);
  const tab = ['running', 'overview'].includes(ui.ptab) ? ui.ptab : 'lifts';
  let body;
  if (tab === 'lifts') body = `
  <h2 class="sect">Exercise progress</h2>
  <section class="card">
    <button class="selectbtn" data-act="openPicker" data-mode="progress"><span>${ex ? esc(ex.name) : 'Choose exercise'}</span><span class="muted small">${ex ? `${usage[ex.id]} sessions` : ''} ▾</span></button>
    ${exBlock}
  </section>
  <h2 class="sect">Weekly overview <span class="muted small">all exercises</span></h2>
  ${muscleBlock}
  <section class="card"><h3>Working sets per week</h3>
    ${barChart(weeks.map(w => ({ label: fmtShort(w), value: setsPerWeek[w] })))}
  </section>`;
  else if (tab === 'running') body = `<div class="run-theme">
  <section class="card"><h3>Running km per week</h3>
    ${barChart(weeks.map(w => ({ label: fmtShort(w), value: +kmPerWeek[w].toFixed(1) })), { color: 'var(--run)' })}
  </section>
  <section class="card"><h3>Pace</h3>
    ${chips('paceView', [['outdoor', 'Outdoor'], ['treadmill', 'Treadmill'], ['all', 'All']], paceView).replace('class="chips"', 'class="chips center"')}
    ${lineChart([{ name: 'pace', color: 'var(--run)', points: paces }], { yLabel: 'min/km', yFmt: v => fmtDur(v), invert: true, cornerNote: 'faster ↑', steps: [5, 10, 15, 30, 60, 120] })}
    <div class="legend shapes">${[['dot', 'Outdoor'], ['hollow', 'Treadmill'], ['ring', 'Race']].filter(([k]) => shapesShown.has(k)).map(([k, l]) => `<span><i class="${k}"></i>${l}</span>`).join('')}</div>
  </section></div>`;
  else if (tab === 'overview') body = overviewHtml();
  return `<header class="top"><h1>Progress</h1></header>
  <div class="tabs">${[['lifts', 'Lifting'], ['running', 'Running'], ['overview', 'Overview']].map(([k, l]) => `<button class="${tab === k ? 'on' : ''} ${k === 'running' ? 'run' : ''}" data-act="ptab" data-k="${k}">${l}</button>`).join('')}</div>
  ${body}
  ${pickerHtml()}${histHtml()}`;
};
routes.progress.tab = 'progress';

function lastWeeks(n) {
  const out = [];
  const d = parseLocal(weekKey(nowIso()));
  for (let i = n - 1; i >= 0; i--) { const x = new Date(d); x.setDate(d.getDate() - i * 7); out.push(isoDate(x)); }
  return out;
}

// ---------- MORE ----------
routes.more = function more() {
  const lb = S.meta.lastBackup, due = backupDue();
  const ago = lb ? daysBetween(lb.slice(0, 10), today()) : null;
  const when = lb ? `${DAY3[parseLocal(lb).getDay()]} ${fmtShort(lb)}, ${fmtTime(lb)}` : '';
  const agoTxt = ago === 0 ? 'today' : ago === 1 ? 'yesterday' : `${ago} days ago`;
  const head = due ? 'Backup due' : lb ? `Backed up ${agoTxt}` : 'Not backed up yet';
  const sub = due ? (lb ? `Last backup ${agoTxt} · ${when}` : 'Never backed up') : lb ? when : 'Nothing to back up yet';
  const photos = S.photos.length ? `Includes ${S.photos.length} photo${S.photos.length === 1 ? '' : 's'} · ${fmtSize(photosSize())}` : '';
  const g = programNow();
  const race = [...S.races].filter(x => x.date >= today() && !x.resultSec).sort((x, y) => (x.date < y.date ? -1 : 1))[0];
  const bw = [...S.bodyweight].sort((x, y) => (x.date < y.date ? 1 : -1))[0];
  const row = (ic, tone, title, value, attrs, tag = 'a') => `<${tag} class="row" ${attrs}><span class="ico ${tone}">${icon(ic, 18)}</span><span class="t">${title}</span><span class="v">${value}</span>${CHEV}</${tag}>`;
  return `<header class="top"><h1>More</h1></header>
  <section class="card backup ${due ? 'due' : ''}">
    <div class="bh"><span class="ico">${icon('shield', 22)}</span><div><b>${head}</b><span>${sub}</span></div></div>
    ${due ? '<p class="small" style="margin:12px 0 0;color:#c9d0d6">Send a copy off the phone now (Gmail, Drive, WhatsApp). It takes a few seconds.</p>' : ''}
    <div class="stats"><div><b>${doneSessions().length}</b><span>sessions</span></div><div><b>${S.runs.length}</b><span>runs</span></div><div><b>${S.exercises.length}</b><span>exercises</span></div></div>
    <div class="actions"><button class="btn primary" data-act="shareBackup">${icon('share', 18, 2.4)}Share backup</button><button class="btn" data-act="exportJson">Save to phone</button></div>
    ${photos ? `<p class="muted small center" style="margin:10px 0 0">${photos}</p>` : ''}
    <p class="safe">${icon('lock', 14)}Your data lives only on this phone.</p>
  </section>
  <h2>Your training</h2>
  <div class="list">
    ${row('cal', '', 'Training program', g ? esc(`${g.p.answers.days} × ${g.p.answers.minutes} min`) : 'Optional', 'href="#/program"')}
    ${row('lift', '', 'Exercises', S.exercises.filter(e => !e.archived).length, 'href="#/exercises"')}
    ${row('flag', 'run', 'Races', race ? `${daysBetween(today(), race.date)} days · ${esc(race.name)}` : S.races.length || 'Add a race', 'href="#/races"')}
    ${row('scale', 'grey', 'Body weight', bw ? `${fmtKg(bw.kg)} kg` : '–', 'href="#/body"')}
  </div>
  <h2>Data</h2>
  <div class="list">
    ${row('grid', 'grey', 'Export for Excel', '.csv', 'data-act="exportCsv"', 'button')}
    ${row('import', 'grey', 'Import from Hevy', 'CSV', 'href="#/import"')}
    <label class="row file"><span class="ico grey">${icon('restore', 18)}</span><span class="t">Restore backup</span><span class="v">Replaces all data</span>${CHEV}<input type="file" accept=".json,.txt,application/json,text/plain" id="restoreFile" aria-label="Restore backup"></label>
  </div>
  <div class="vline"><span class="muted small">Lift Run Journey · ${APP_VERSION}</span><button class="link small" data-act="checkUpdate">Check for updates</button></div>`;
};
routes.more.tab = 'more';
routes.more.after = () => {
  const f = document.getElementById('restoreFile');
  if (f) f.onchange = async () => {
    const file = f.files[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (data.app !== 'lift-run-journey' || !data.data) throw new Error('Not a Lift Run Journey backup.');
      // Show what is in the file next to what is on the phone, so an old backup is not restored by mistake.
      const n = (arr, f = () => true) => (arr || []).filter(f).length;
      const d = data.data, when = data.exportedAt ? new Date(data.exportedAt) : null;
      const pl = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
      const showAct = n(d.activities) + S.activities.length > 0; // bike and swim only when there are any
      const col = (head, ses, runs, act, bw, ph) => `<div><b>${head}</b>${pl(ses, 'session')}<br>${pl(runs, 'run')}<br>${showAct ? `${act} bike/swim<br>` : ''}${bw} body weight<br>${pl(ph, 'photo')}</div>`;
      const cmp = `<div class="cmp">${col('In the backup', n(d.sessions, x => x.status === 'done'), n(d.runs), n(d.activities), n(d.bodyweight), n(d.photos))}${col('On this phone now', doneSessions().length, S.runs.length, S.activities.length, S.bodyweight.length, S.photos.length)}</div>`;
      const msg = `Backup${when ? ` from ${fmtDate(isoDate(when))} ${isoDateTime(when).slice(11)}` : ''}. It replaces ALL data on this phone.`;
      if (!(await ask(msg, { title: 'Restore this backup?', ok: 'Replace all data', danger: true, html: cmp }))) { f.value = ''; return; }
      for (const s of STORES) {
        await db.clear(s);
        if (data.data[s]) await db.putMany(s, data.data[s]);
      }
      await load();
      toast('Backup restored');
      rerender();
    } catch (e) { tell(e.message, 'Restore failed'); }
  };
};

// ---------- TRAINING PROGRAM ----------
// Optional. Built from 7 answers by js/program.js; lives in meta (so it is in every backup). The exercise list is locked
// for a 6-week cycle (p.lock) so each exercise keeps its progress history; it is rebuilt only for a new cycle or by Change answers.
const byExName = n => S.exercises.find(e => e.name.toLowerCase() === n.toLowerCase());
const progState = () => S.meta.program || null;
const sortByStart = arr => [...arr].sort((a, b) => (a.start < b.start ? -1 : 1));
const liftSets = e => { const ex = exById(e.exId); return ex && ex.kind === 'lift' ? workingSets(e, ex).length : 0; };
const cycleNow = p => cycleOf(programWeek(p.created, nowIso()));
const buildFor = (p, cycle) => genProgram(p.answers, { sets: p.sets, perSession: p.perSession, week: cycle, fresh: p.fresh?.cycle === cycle ? p.fresh.list : [] });
function programNow(p = progState()) {
  if (!p) return null;
  const week = programWeek(p.created, nowIso()), cycle = cycleOf(week);
  const g = p.lock && p.lock.cycle === cycle ? p.lock.g : buildFor(p, cycle);
  if (!g || g.fail) return null;
  return { ...g, p, week, cycle, deload: isDeloadWeek(week), today: (p.next || 0) % g.sessions.length };
}
// The program with its list locked for the current cycle (built once at the start of a cycle, then kept).
function lockFor(p) {
  const cycle = cycleNow(p);
  if (p.lock && p.lock.cycle === cycle) return p;
  const g = buildFor(p, cycle);
  return g.fail ? p : { ...p, lock: { cycle, g } };
}
const weekLabel = g => `week ${(g.week % CYCLE_WEEKS) + 1} of ${CYCLE_WEEKS}${g.deload ? ' · deload' : ''}`;
// Program days are numbered "Program #1, #2…" (not "Day", which read like a calendar day). Home shows nothing of the program.
const dayLabel = (g, i) => `Program #${i + 1} · ${g.sessions[i].name}`;
function fillDraftDay(g, i) {
  draft.exIds = g.sessions[i].items.map(x => byExName(x.n)).filter(Boolean).map(e => e.id);
  draft.program = { day: i, deload: g.deload, dayIds: [...draft.exIds] }; // the day's own list, before any edits
}

function planProgramHtml() {
  const g = programNow();
  if (!g) {
    if (S.meta.programOfferHidden) return '';
    return `<div class="card offer"><a href="#/program"><b>Want a training program?</b><span>7 questions · about a minute · optional</span></a><button class="xx" data-act="hideOffer" aria-label="Not now">×</button></div>`;
  }
  const dp = draft.program;
  const title = dp && !dp.free ? dayLabel(g, dp.day) : 'Free session';
  const sub = dp && !dp.free ? `${g.p.answers.split || 'Full body'} · ${weekLabel(g)}` : 'The program waits for your next session';
  return `<button class="card progline" data-act="openDaySheet"><span class="ico">${icon('cal', 20)}</span><div><b>${esc(title)}</b><span>${esc(sub)}</span></div><span class="go">${CHEV}</span></button>
    <div class="freelink">${dp && !dp.free ? '<button class="link" data-act="pickDay" data-i="free">Free session instead</button>' : `<button class="link" data-act="pickDay" data-i="${g.today}">Back to Program #${g.today + 1}</button>`}</div>
    ${dp && !dp.free && g.deload ? '<p class="deloadnote"><b>Deload week.</b> Half the sets, same weights, stop 3–4 reps before failure. Lighter on purpose — it helps you come back stronger.</p>' : ''}`;
}
function daySheetHtml() {
  if (!ui.daySheet) return '';
  const g = programNow();
  if (!g) return '';
  const lastDone = i => sortByStart(doneSessions().filter(s => s.program && s.program.day === i && !s.program.free)).at(-1);
  const rows = g.sessions.map((d, i) => {
    const last = lastDone(i);
    const on = draft.program && !draft.program.free && draft.program.day === i;
    return `<button class="pick ${on ? 'on' : ''}" data-act="pickDay" data-i="${i}"><span>${esc(dayLabel(g, i))}</span><span class="muted small">${i === g.today ? 'Next in order' : last ? `Last done ${fmtShort(last.start)}` : ''}</span></button>`;
  }).join('');
  return `<div class="modal" data-act="closeDaySheet"><div class="sheet day" data-act="noop"><div class="sheethead"><b class="grow">Choose program</b><button class="btn small" data-act="closeDaySheet">Cancel</button></div>
    <div class="sheetbody">${rows}<button class="pick ${draft.program?.free ? 'on' : ''}" data-act="pickDay" data-i="free"><span>Free session</span><span class="muted small">Choose your own exercises · the program waits</span></button></div></div></div>`;
}

// On start: lock the list for the current cycle; once a week at most, exercises per session from the trend of planned vs done
// (only the end of each session changes); the sets habit is read again only when a new cycle starts.
async function adaptProgram() {
  const p = progState();
  if (!p) return;
  const newCycle = !p.lock || p.lock.cycle !== cycleNow(p);
  const today = isoDate(new Date());
  const done = sortByStart(doneSessions());
  const prog = done.filter(s => s.program && !s.program.free && !s.program.deload);
  const did = s => s.program.planned.filter(id => s.entries.some(e => e.exId === id && countedSets(e, exById(e.exId) || {}) > 0));
  const trend = prog.map(s => ({ start: s.start, end: s.end, planned: s.program.planned.length, done: did(s).length }));
  let np = { ...p, changes: [...(p.changes || [])] };
  const lifts = done.filter(s => s.entries.some(e => liftSets(e) > 0));
  const habit = setsHabit(lifts, liftSets);
  if (newCycle && p.lock && lifts.length >= 4 && habit !== p.sets) {
    np.changes.push({ date: today, kind: 'sets', from: p.sets, to: habit, text: `${habit} sets per exercise this cycle, like you usually do.` });
    np.sets = habit; np.lastSets = today;
  }
  np = lockFor(np);
  const r = adaptPace({ perSession: p.perSession, minutes: p.answers.minutes, days: p.answers.days, lastChange: p.lastChange }, trend, today);
  if (r.change && np.lock) {
    const next = buildFor({ ...np, perSession: r.perSession }, np.lock.cycle);
    if (!next.fail) {
      np.changes.push({ date: today, kind: 'pace', ...r.change, cycle: np.lock.cycle, before: np.lock.g });
      np = { ...np, perSession: r.perSession, lastChange: today, lock: { ...np.lock, g: paceLock(np.lock.g, next) } };
    }
  }
  const nameOf = id => exById(id)?.name;
  const skipped = skippedTwice(prog.map(s => ({ plannedNames: s.program.planned.map(nameOf), doneNames: did(s).map(nameOf) })))
    .filter(n => !(p.answers.avoid || []).includes(n) && !(p.kept || []).includes(n));
  np.suggest = skipped[0] || null;
  if (JSON.stringify(np) !== JSON.stringify(p)) await setMeta('program', lightReps(np));
}

const pfDefaults = () => {
  const recent = x => daysBetween(x.date, isoDate(new Date())) <= 28;
  const runs = (S.runs.filter(recent).length + S.activities.filter(recent).length) / 4; // cardio: runs, bike rides and swims
  return { goal: 'Build muscle', exp: 'Over 3 years', days: 3, split: 'Full body', minutes: 60, prio: [], equip: ['dumbbell', 'bodyweight'], noMachines: [], cardio: runs >= 5 ? '5+' : runs >= 3 ? '3–4' : runs >= 1 ? '1–2' : 'None', easy: [], avoid: [], runsPerWeek: runs };
};
const pchips = (k, opts, on) => `<div class="chips">${opts.map(([v, l]) => `<button class="chip ${on(v) ? 'on' : ''}" data-act="pf" data-k="${k}" data-v="${esc(v)}">${esc(l)}</button>`).join('')}</div>`;
function programForm() {
  const f = ui.progForm;
  if (ui.progMachines) {
    return `<header class="top"><button class="back" data-act="pfMachines" aria-label="Back">${BACK}</button><h1>Which machines?</h1></header>
    <p class="muted small">All are ticked when you choose Machines. Untick what your gym does not have.</p>
    <div class="list mlist">${MACHINES.map(([l]) => `<button class="row" data-act="pf" data-k="noMachines" data-v="${esc(l)}"><span>${esc(l)}</span><span class="ck ${f.noMachines.includes(l) ? 'off' : ''}">✓</span></button>`).join('')}</div>
    <div class="actions"><button class="btn primary wide" data-act="pfMachines">Done</button></div>`;
  }
  const one = k => v => String(f[k]) === String(v);
  const many = k => v => f[k].includes(v);
  const splits = SPLIT_OPTIONS[f.days];
  const runs = Math.round(f.runsPerWeek || 0);
  return `<header class="top"><button class="back" data-act="back" data-h="#/more" aria-label="Back">${BACK}</button><h1>Training program</h1></header>
  <p class="muted small">7 questions · about a minute. Change them any time. A program is a suggestion: you can still change every session.</p>
  <section class="card pq">
    <label>Main goal</label>${pchips('goal', ['Build muscle', 'Get stronger', 'Lose fat'].map(x => [x, x]), one('goal'))}
    <label>How long have you been lifting?</label>${pchips('exp', ['Under 1 year', '1–3 years', 'Over 3 years'].map(x => [x, x]), one('exp'))}
    <label>Days per week</label>${pchips('days', [2, 3, 4, 5, 6].map(x => [x, String(x)]), one('days'))}
    ${splits.length > 1 ? `<label>Split</label>${pchips('split', splits.map(x => [x, x]), one('split'))}<p class="hint">${f.split === 'Full body' ? `Full body trains each muscle ${f.days} times a week — it favours your priorities most often.` : 'Each muscle gets fewer days a week; priorities get extra sets less often.'}</p>` : ''}
    <label>Time per session</label>${pchips('minutes', [45, 60, 75, 90].map(x => [x, `${x} min`]), one('minutes'))}
  </section>
  <section class="card pq">
    <label>Priority muscles</label><p class="hint">Up to 2. Every other muscle is still trained at least once a week.</p>${pchips('prio', PRIORITIES.map(x => [x, x]), many('prio'))}
    <label>Equipment you have</label>${pchips('equip', EQUIPMENT.map(x => x), many('equip'))}${f.equip.includes('machine') ? '<button class="link" data-act="pfMachines">Which machines? ›</button>' : ''}
    <label>Cardio per week</label>${pchips('cardio', ['None', '1–2', '3–4', '5+'].map(x => [x, x]), one('cardio'))}${runs ? `<p class="auto">From your logged cardio: about ${runs} a week</p>` : ''}
    <label>Anything to go easy on? <span class="opt">optional</span></label>${pchips('easy', ['Knees', 'Lower back', 'Shoulders', 'Wrists'].map(x => [x, x]), many('easy'))}<p class="hint">If something hurts, check with a professional.</p>
    ${f.avoid?.length ? `<label>Not in your program</label><p class="hint">Exercises you replaced. Tap × to bring one back.</p><div class="chips">${f.avoid.map(n => `<button class="chip" data-act="pfUnavoid" data-v="${esc(n)}">${esc(n)} ×</button>`).join('')}</div>` : ''}
  </section>
  <div class="actions"><button class="btn primary wide" data-act="createProgram">${progState() ? 'Update program' : 'Create program'}</button></div>`;
}

routes.program = function program() {
  if (ui.progForm) return programForm();
  const g = programNow();
  if (!g) { ui.progForm = pfDefaults(); return programForm(); }
  const p = g.p, a = p.answers;
  const show = ui.progDay != null && ui.progDay < g.sessions.length ? ui.progDay : g.today;
  const day = g.sessions[show];
  const recent = (p.changes || []).map((c, i) => ({ ...c, i })).filter(c => !c.undone && !c.fixed && daysBetween(c.date, isoDate(new Date())) < 7);
  const sug = p.suggest ? `<div class="ur"><span>${esc(p.suggest)} was skipped twice. Replace it?</span><span class="acts"><a data-act="progReplace">Replace</a><a data-act="progKeep">Keep</a></span></div>` : '';
  const upd = recent.length || sug ? `<section class="card upd"><b>Updated this week</b>${recent.map(c => `<div class="ur"><span>${esc(c.text)}</span><a data-act="progUndo" data-i="${c.i}">Undo</a></div>`).join('')}${sug}</section>` : '';
  const strong = a.goal === 'Get stronger' ? Object.keys(p.prevReps || {}).map(id => exById(id)?.name).filter(Boolean) : [];
  let k = 0;
  const row = x => {
    const ex = byExName(x.n);
    const reps = ex ? `${ex.repMin}–${ex.repMax} reps` : '';
    return `<button class="row" data-act="progReplaceEx" data-n="${esc(x.n)}"><div class="l"><span class="num">${++k}</span><div><div class="nm">${esc(x.n)}</div><div class="mu">${MUSCLE_LABEL[x.m]}${g.prioM.includes(x.m) ? '<span class="pri">Priority</span>' : ''}</div></div></div><div class="right"><b>${g.deload ? deloadSets(g.sets) : g.sets} sets</b><span>${reps}</span></div></button>`;
  };
  const why = [
    `${a.days} days × ${g.S} exercises, ${g.sets} sets each — fits ${a.minutes} min. The number of exercises follows how you actually train: it changes by one when your last sessions show a clear trend, at most once a week.`,
    g.prio.length ? `${g.prio.join(' and ')} get the extra exercises. Big muscles that are not a priority take turns for a 2nd exercise when the week is tight.` : 'Every muscle gets at least one exercise a week.',
    'Reps follow each exercise’s own range (More → Exercises). Weights come from your history, as in any session.',
    strong.length ? `Get stronger: ${strong.join(' and ')} use 3–6 reps.` : '',
    a.goal === 'Lose fat' ? 'Food and cardio move the scale; lifting keeps your muscle while you lose fat.' : '',
    'Every 6th week is a deload week: same exercises, half the sets.',
    ...g.notes,
  ].filter(Boolean);
  return `<header class="top"><button class="back" data-act="back" data-h="#/more" aria-label="Back">${BACK}</button><h1>Training program</h1></header>
  ${upd}
  <section class="card"><h3 class="ph">${esc(a.split || 'Full body')} · ${a.days} × ${a.minutes} min</h3><p class="muted small" style="margin:0">${esc(a.goal)} · ${weekLabel(g)}</p>
    ${g.prio.length ? `<div class="prio"><span>Priority</span>${g.prio.map(x => `<b>${esc(x)}</b>`).join('')}</div>` : ''}</section>
  <div class="seg">${g.sessions.map((_, i) => `<button class="${i === show ? 'on' : ''}" data-act="progDay" data-i="${i}">${g.sessions.length <= 3 ? 'Program ' : ''}#${i + 1}${i === g.today ? '<span class="dot"></span>' : ''}</button>`).join('')}</div>
  <div class="dayhead"><h2>${esc(day.name)}</h2><p>Program #${show + 1}${show === g.today ? ' · next' : ''} · ${day.items.length} exercises · ${g.deload ? deloadSets(g.sets) : g.sets} sets</p></div>
  <div class="list exl">${day.items.map(row).join('')}</div>
  <p class="hint center">Tap an exercise to replace it.</p>
  <details class="card why"><summary>Why this program</summary><ul>${why.map(w => `<li>${esc(w)}</li>`).join('')}</ul></details>
  <div class="actions"><button class="btn wide" data-act="progEdit">Change answers</button></div>
  <div class="center"><button class="dellink" data-act="progStop">Stop program</button></div>`;
};
routes.program.tab = 'more';

// Small isolation exercises (side and rear delts, calves, core) aim for 12–20 reps while they are in the program,
// unless their range was changed from the default 8–12. The old range comes back with restoreReps().
const LIGHT = ['sdelt', 'rdelt', 'calves', 'abs'];
function lightReps(p) {
  const g = programNow(p);
  if (!g) return p;
  const prevReps = { ...(p.prevReps || {}) };
  for (const s of g.sessions) for (const x of s.items) {
    const ex = byExName(x.n);
    if (!ex || !LIGHT.includes(x.m) || prevReps[ex.id] || ex.format === 'hold' || ex.format === 'dist' || ex.repMin !== 8 || ex.repMax !== 12) continue;
    prevReps[ex.id] = [ex.repMin, ex.repMax]; ex.repMin = 12; ex.repMax = 20; save('exercises', ex);
  }
  return { ...p, prevReps };
}

// Leave one exercise out of the program; the next option for that muscle takes its place. Undone in Change answers.
function replaceInProgram(n) {
  const p = progState();
  const answers = { ...p.answers, avoid: [...new Set([...(p.answers.avoid || []), n])] };
  const locked = lockFor(p);
  if (!locked.lock) return;
  const m = locked.lock.g.sessions.flatMap(s => s.items).find(x => x.n === n)?.m;
  const r = replaceInLock(locked.lock.g, answers, n);
  const gone = r.gone && m && !r.g.sessions.some(s => s.items.some(x => x.m === m));
  setMeta('program', lightReps({ ...locked, answers, suggest: p.suggest === n ? null : p.suggest, lock: { ...locked.lock, g: r.g } }));
  if (draft?.program && !draft.program.free && !activeSession()) { draft = null; setMeta('draft', null); } // the next Plan uses the new list
  toast(gone ? `${MUSCLE_LABEL[m]}: no other option, left out` : 'Replaced from the next session');
  rerender();
}

// Get stronger: the two main lifts use 3–6 reps; their own ranges come back when the program stops or changes goal.
function restoreReps(p) {
  for (const [id, [lo, hi]] of Object.entries(p?.prevReps || {})) { const ex = exById(id); if (ex) { ex.repMin = lo; ex.repMax = hi; save('exercises', ex); } }
}

// Exercises list / edit
routes.exercises = function exercises() {
  const block = (k, title) => {
    const arr = S.exercises.filter(e => e.kind === k).sort((a, b) => a.name.localeCompare(b.name));
    return `<h2>${title}</h2><div class="list">${arr.map(e => `<a class="row" href="#/exercise/${e.id}"><div><b class="${e.archived ? 'muted' : ''}">${esc(e.name)}</b><span class="muted small">${e.group} · ${e.equipment}${e.unilateral || e.perSide ? ' · L/R' : ''}${e.load === 'total' ? ' · total 2 DB' : ''}${e.archived ? ' · hidden' : ''}</span></div><span class="muted">›</span></a>`).join('')}</div>`;
  };
  return `<header class="top"><button class="back" data-act="back" data-h="#/more" aria-label="Back">${BACK}</button><h1>Exercises</h1></header>
  <div class="actions"><button class="btn" data-act="newEx">+ New exercise</button></div>
  ${block('lift', 'Lifts')}${block('core', 'Core')}${block('mobility', 'Mobility')}`;
};
routes.exercises.tab = 'more';

routes.exercise = function exercise(id) {
  const e = exById(id);
  if (!e) return '<p>Not found.</p>';
  ui.exEdit = e;
  const opt = (field, list, val) => chips(`ex:${field}`, list.map(x => (Array.isArray(x) ? x : [x, x])), val);
  return `<header class="top"><button class="back" data-act="back" data-h="#/exercises" aria-label="Back">${BACK}</button><h1>Edit exercise</h1></header>
  <section class="card form">
    <label>Name</label><input data-exf="name" value="${esc(e.name)}">
    <label>Kind</label>${opt('kind', [['lift', 'Lift'], ['core', 'Core'], ['mobility', 'Mobility']], e.kind)}
    <label>Log as</label>${opt('format', [['wr', 'Weight + reps'], ['r', 'Reps only'], ['hold', 'Hold (sec)'], ['dist', 'Distance (m)']], e.format)}
    <label>Left / right separately</label>${opt('unilateral', [[true, 'Yes'], [false, 'No']], !!(e.unilateral || e.perSide))}
    ${e.format === 'wr' ? `
      <label>Equipment</label>${opt('equipment', [['dumbbell', 'dumbbell'], ['barbell', 'barbell'], ['machine', 'machine'], ['cable', 'cable'], ['smith', 'smith machine'], ['bodyweight', 'bodyweight']], e.equipment)}
      ${['machine', 'cable', 'smith'].includes(e.equipment) ? `<p class="muted small">Weight step: ${e.step} kg (${e.equipment === 'smith' ? '5 kg plate each side' : 'gym stacks go up 5 kg'}).</p>` : `
      <label>Weight entered as</label>${opt('load', [['single', 'Per dumbbell / stack'], ['total', 'Total of 2 dumbbells']], e.load)}
      <label>Weight step (kg)</label>${opt('step', [[1.5, '1.5'], [2, '2'], [2.5, '2.5'], [3, '3']], e.step)}`}
      ${e.load === 'total' ? `<p class="muted small">Recommendation step = ${effStep(e)} kg total (${e.step} kg per dumbbell).</p>` : ''}` : ''}
    <label>Muscle group</label>${opt('group', GROUPS, e.group)}
    ${e.kind === 'lift' ? `<div class="grid2"><div><label>Rep range min</label><input inputmode="numeric" data-exf="repMin" value="${e.repMin}"></div><div><label>Rep range max</label><input inputmode="numeric" data-exf="repMax" value="${e.repMax}"></div></div>` : ''}
    <label>Show in picker</label>${opt('archived', [[false, 'Yes'], [true, 'Hidden']], !!e.archived)}
  </section>`;
};
routes.exercise.tab = 'more';
routes.exercise.after = () => {
  document.querySelectorAll('[data-exf]').forEach(inp => {
    inp.onchange = () => {
      const e = ui.exEdit, f = inp.dataset.exf;
      if (f === 'name') {
        const v = inp.value.trim();
        if (!v) return;
        if (S.exercises.some(x => x.id !== e.id && x.name.toLowerCase() === v.toLowerCase())) { tell('That name already exists.'); inp.value = e.name; return; }
        e.name = v;
      } else e[f] = parseInt(inp.value, 10) || e[f];
      save('exercises', e);
      toast('Saved');
    };
  });
};

// Races
routes.races = function races() {
  const list = [...S.races].sort((a, b) => (a.date < b.date ? -1 : 1));
  const r = ui.raceEdit || { id: null, name: '', date: '', distKm: '', targetSec: null, resultSec: null };
  return `<div class="run-theme"><header class="top"><button class="back" data-act="back" data-h="#/more" aria-label="Back">${BACK}</button><h1>Races</h1></header>
  <div class="list">${list.map(x => `<button class="row" data-act="editRace" data-id="${x.id}"><div><b>${esc(x.name)}</b><span class="muted small">${fmtDate(x.date)} · ${x.distKm} km</span></div><div class="right">${x.resultSec ? `<b>${fmtDur(x.resultSec)}</b><span class="muted small">result</span>` : x.targetSec ? `<span class="muted small">target ${fmtDur(x.targetSec)}</span>` : ''}</div></button>`).join('') || '<p class="muted">No races yet.</p>'}</div>
  <section class="card form"><h3>${r.id ? 'Edit race' : 'Add race'}</h3>
    <label>Name</label><input id="rcName" value="${esc(r.name)}" placeholder="e.g. 10K race">
    <div class="grid2">
      <div><label>Date</label><input id="rcDate" type="date" value="${r.date}"></div>
      <div><label>Distance (km)</label><input id="rcDist" inputmode="decimal" value="${r.distKm}"></div>
      <div><label>Target (h:mm:ss)</label><input id="rcTarget" value="${r.targetSec ? fmtDur(r.targetSec) : ''}" placeholder="optional"></div>
      <div><label>Result (h:mm:ss)</label><input id="rcResult" value="${r.resultSec ? fmtDur(r.resultSec) : ''}" placeholder="after the race"></div>
    </div>
    <div class="actions"><button class="btn primary" data-act="saveRace">Save</button>${r.id ? `<button class="btn ghost" data-act="cancelRace">Cancel</button><button class="btn danger" data-act="delRace" data-id="${r.id}">Delete</button>` : ''}</div>
  </section></div>`;
};
routes.races.tab = 'more';

// Body weight
routes.body = function body() {
  const list = [...S.bodyweight].sort((a, b) => (a.date < b.date ? 1 : -1));
  const pts = [...list].reverse().map(b => ({ x: parseLocal(b.date), y: b.kg, label: `${fmtShort(b.date)}: ${b.kg} kg` }));
  return `<header class="top"><button class="back" data-act="back" data-h="#/more" aria-label="Back">${BACK}</button><h1>Body weight</h1></header>
  <section class="card">${lineChart([{ name: 'kg', color: 'var(--accent)', points: pts }], { yLabel: 'kg' })}</section>
  <section class="card form"><div class="grid2"><div><label>Date</label><input id="bwDate" type="date" value="${today()}"></div><div><label>kg</label><input id="bwKg" inputmode="decimal" placeholder="71.5"></div></div>
  <div class="actions"><button class="btn primary" data-act="saveBw">+ Add weight</button></div></section>
  <div class="list">${list.map(b => `<div class="row"><span>${fmtDate(b.date)}</span><span><b>${b.kg} kg</b> <button class="icon" data-act="delBw" data-id="${b.id}">×</button></span></div>`).join('')}</div>`;
};
routes.body.tab = 'more';

// Hevy import
routes.import = function imp() {
  const h = ui.hevy;
  return `<header class="top"><button class="back" data-act="back" data-h="#/more" aria-label="Back">${BACK}</button><h1>Import from Hevy</h1></header>
  <section class="card form">
    <p class="small">In Hevy: Profile → Settings → Export &amp; Import Data → Export Workouts. Then pick the CSV file here.</p>
    <label>Offshore periods (one per line, YYYY-MM-DD to YYYY-MM-DD)</label>
    <textarea id="periods" rows="5" placeholder="2026-05-19 to 2026-06-20">${esc(S.meta.offshorePeriods || '')}</textarea>
    <p class="muted small">Sessions in these dates are tagged Offshore. Others: machine/cable exercises → Gym, the rest → Home. Treadmill rows are skipped.</p>
    <label class="btn file">Choose Hevy CSV<input type="file" accept=".csv,text/csv" id="hevyFile"></label>
  </section>
  ${h ? `<section class="card"><h3>Preview</h3>
    <div class="stats"><div><b>${h.stats.sessions}</b><span>sessions</span></div><div><b>${h.stats.sets}</b><span>sets</span></div><div><b>${h.stats.runs}</b><span>runs</span></div></div>
    <p class="small">Home ${h.stats.loc.Home} · Gym ${h.stats.loc.Gym} · Offshore ${h.stats.loc.Offshore}</p>
    <p class="small">New exercises: ${h.exercises.length} · Left/right sets from notes: ${h.stats.lr} · Treadmill rows skipped: ${h.stats.skipped}</p>
    ${h.dupes ? `<p class="small warntext">${h.dupes} sessions already imported will be skipped.</p>` : ''}
    <div class="actions"><button class="btn primary" data-act="doImport">Import</button><button class="btn ghost" data-act="cancelImport">Cancel</button></div>
  </section>` : ''}`;
};
routes.import.tab = 'more';
routes.import.after = () => {
  const f = document.getElementById('hevyFile');
  const p = document.getElementById('periods');
  if (p) p.onchange = () => setMeta('offshorePeriods', p.value);
  if (f) f.onchange = async () => {
    const file = f.files[0];
    if (!file) return;
    try {
      await setMeta('offshorePeriods', p.value);
      const res = convertHevy(await file.text(), p.value, S.exercises);
      const have = new Set(S.sessions.filter(s => s.source === 'hevy').map(s => s.start));
      const haveRuns = new Set(S.runs.filter(r => r.source === 'hevy').map(r => r.date));
      res.dupes = res.sessions.filter(s => have.has(s.start)).length;
      res.sessions = res.sessions.filter(s => !have.has(s.start));
      res.runs = res.runs.filter(r => !haveRuns.has(r.date));
      const haveActs = new Set(S.activities.filter(a => a.source === 'hevy').map(a => `${a.date}|${a.sport}`));
      res.activities = (res.activities || []).filter(a => !haveActs.has(`${a.date}|${a.sport}`));
      ui.hevy = res;
      rerender();
    } catch (e) { tell(e.message); }
  };
};

// ---------- actions ----------
const actions = {
  goto: el => (TABS.includes(el.dataset.h) ? goTab(el.dataset.h) : go(el.dataset.h)),
  back: el => goBack(el.dataset.h || '#/'),
  newPlan: () => {
    const act = activeSession();
    if (act) { go(`#/workout/${act.id}`); return; }
    if (!draft) { draft = newDraft(); const g = programNow(); if (g) fillDraftDay(g, g.today); saveDraft(); }
    go('#/plan');
  },
  chip: el => {
    const { name, val } = el.dataset;
    const v = val === 'true' ? true : val === 'false' ? false : val;
    if (['location', 'sleep'].includes(name)) {
      draft[name] = String(draft[name]) === String(v) ? null : name === 'sleep' ? +v : v;
      saveDraft();
    } else if (name === 'histFilter') ui.histFilter = v;
    else if (name === 'progMetric') ui.progMetric = v;
    else if (name === 'paceView') ui.paceView = v;
    else if (name === 'ovDays') ui.ovDays = +v;
    else if (name === 'mview') ui.mview = v;
    else if (name === 'mweek') ui.mweek = +v;
    else if (name.startsWith('rir:')) {
      const s = S.sessions.find(x => x.id === current.args[0]);
      const e = s.entries[+name.split(':')[1]];
      const lastDone = [...e.sets].reverse().find(x => x.doneAt);
      if (lastDone) { lastDone.rir = lastDone.rir === +v ? undefined : +v; save('sessions', s); }
    } else if (name.startsWith('rest:')) {
      const ei = +name.split(':')[1];
      const s = S.sessions.find(x => x.id === current.args[0]);
      const e = s.entries[ei], ex = exById(e.exId);
      if (v === 'custom') ui.restCustom = ui.restCustom === ei ? null : ei;
      else { e.rest = +v; e.restFrom = 'chosen'; ex.rest = +v; ui.restCustom = null; save('exercises', ex); save('sessions', s); }
    } else if (name.startsWith('sloc:')) {
      const s = S.sessions.find(x => x.id === name.split(':')[1]);
      s.location = v; save('sessions', s); toast('Location updated');
    } else if (name === 'rsport') {
      // Time, date, heart rate, effort, location and notes carry over; a distance does not (km vs m).
      const r = ui.runEdit;
      if (r.sport !== v) { r.sport = v; r.dist = null; r.setting = v === 'run' ? null : SPORTS[v].settings[0]; ui.runAnimated = false; }
    } else if (name === 'rset') ui.runEdit.setting = v;
    else if (['rtype', 'rrpe', 'rloc', 'rsleep'].includes(name)) {
      const r = ui.runEdit;
      const key = { rtype: 'type', rrpe: 'rpe', rloc: 'location', rsleep: 'sleep' }[name];
      const nv = ['rpe', 'sleep'].includes(key) ? +v : v;
      r[key] = r[key] === nv && key !== 'type' ? null : nv;
    } else if (name.startsWith('ex:')) {
      const e = ui.exEdit, f = name.slice(3);
      if (f === 'unilateral') { e.unilateral = v; e.perSide = v && e.kind === 'mobility'; }
      else if (f === 'step') e.step = +v;
      else if (f === 'equipment') { e.equipment = v; e.step = defaultStep(v) || e.step; }
      else e[f] = v;
      save('exercises', e);
    }
    rerender();
  },
  showHist: el => { ui.hist = el.dataset.id; ui.histTab = 'records'; openSheet(); rerender(); },
  histTab: el => { ui.histTab = el.dataset.k; rerender(); },
  closeHist: () => closeSheet(),
  noop: () => {},
  ptab: el => { ui.ptab = el.dataset.k; rerender(); },
  histToProgress: el => { ui.progEx = el.dataset.id; ui.ptab = 'lifts'; goTab('#/progress'); },
  why: el => { ui.openWhy[el.dataset.k] = !ui.openWhy[el.dataset.k]; rerender(); },
  mv: el => {
    const i = +el.dataset.i, j = i + +el.dataset.d;
    if (j < 0 || j >= draft.exIds.length) return;
    [draft.exIds[i], draft.exIds[j]] = [draft.exIds[j], draft.exIds[i]];
    saveDraft(); rerender();
  },
  hideOffer: () => { setMeta('programOfferHidden', true); rerender(); },
  openDaySheet: () => { ui.daySheet = true; openSheet(); rerender(); },
  closeDaySheet: () => closeSheet(),
  pickDay: el => {
    const g = programNow();
    if (!g) return;
    if (el.dataset.i === 'free') { draft.program = { free: true }; draft.exIds = []; }
    else fillDraftDay(g, +el.dataset.i);
    saveDraft(); closeSheet();
  },
  pf: el => {
    const f = ui.progForm, k = el.dataset.k, v = el.dataset.v;
    if (['prio', 'equip', 'easy', 'noMachines'].includes(k)) {
      if (f[k].includes(v)) f[k] = f[k].filter(x => x !== v);
      else if (k !== 'prio' || f.prio.length < 2) f[k] = [...f[k], v];
      else toast('Up to 2 priority muscles');
    } else f[k] = ['days', 'minutes'].includes(k) ? +v : v;
    if (k === 'days' && !SPLIT_OPTIONS[f.days].includes(f.split)) f.split = defaultSplit(f.days);
    rerender();
  },
  pfMachines: () => { ui.progMachines = !ui.progMachines; rerender(); window.scrollTo(0, 0); },
  createProgram: () => {
    const f = ui.progForm, old = progState();
    if (!f.equip.length) { toast('Choose your equipment'); return; }
    const { runsPerWeek, ...answers } = f;
    const lifts = sortByStart(doneSessions().filter(s => s.entries.some(e => liftSets(e) > 0)));
    const sets = old ? old.sets : setsHabit(lifts, liftSets);
    const perSession = old && old.answers.minutes === answers.minutes ? old.perSession : SLOTS_BY_SETS[sets][answers.minutes];
    let p = { answers: { ...answers, avoid: answers.avoid || [] }, created: isoDate(new Date()), sets, perSession, next: 0, changes: [], prevReps: {} };
    if (old) {
      // Change answers keeps the timeline: same start date (week of 6, deload) and next program day. Earlier automatic
      // changes stay in the record but can no longer be undone (their lists were made with the old answers).
      const { lock, fresh, suggest, prevReps, answers: _a, ...keep } = old;
      p = { ...keep, ...p, created: old.created, next: old.next || 0, changes: (old.changes || []).map(c => ({ ...c, fixed: true })) };
      // Equipment just added (a type, or a machine ticked again) is used in this cycle's list.
      const was = old.answers, off = new Set(was.noMachines || []);
      const list = [...(answers.equip || []).filter(e => !(was.equip || []).includes(e)),
        ...MACHINES.filter(([k]) => off.has(k) && !(answers.noMachines || []).includes(k)).flatMap(([, ns]) => ns)];
      if (list.length) p.fresh = { cycle: cycleNow(p), list };
    }
    restoreReps(old);
    if (answers.goal === 'Get stronger') {
      const g = genProgram(p.answers, { sets, perSession: p.perSession });
      for (const n of g.fail ? [] : strengthLifts(g)) { const ex = byExName(n); if (ex) { p.prevReps[ex.id] = [ex.repMin, ex.repMax]; ex.repMin = 3; ex.repMax = 6; save('exercises', ex); } }
    }
    setMeta('program', lightReps(lockFor(p)));
    if (draft && !activeSession()) { draft = null; setMeta('draft', null); } // the next Plan starts from the new program
    ui.progForm = null; ui.progMachines = false; ui.progDay = null;
    toast(old ? `Program updated · ${weekLabel(programNow()).replace(' · deload', '')} continues` : 'Program created');
    rerender(); window.scrollTo(0, 0);
  },
  progDay: el => { ui.progDay = +el.dataset.i; rerender(); },
  progEdit: () => { ui.progForm = { ...pfDefaults(), ...progState().answers, runsPerWeek: pfDefaults().runsPerWeek }; rerender(); window.scrollTo(0, 0); },
  progStop: async () => {
    if (!(await ask('Your sessions and history stay. Lift goes back to a free plan.', { title: 'Stop the program?', ok: 'Stop program', danger: true }))) return;
    restoreReps(progState()); setMeta('program', null);
    if (draft?.program && !activeSession()) { draft = null; setMeta('draft', null); }
    toast('Program stopped'); goBack('#/more');
  },
  progUndo: el => {
    const p = progState(), c = p.changes[+el.dataset.i];
    const np = { ...p, changes: p.changes.map((x, i) => (i === +el.dataset.i ? { ...x, undone: true } : x)) };
    if (c.kind === 'pace') {
      np.perSession = c.from;
      if (c.before && np.lock?.cycle === c.cycle) np.lock = { ...np.lock, g: c.before };
    } else { np.sets = c.from; delete np.lock; }
    setMeta('program', lightReps(lockFor(np))); toast('Undone'); rerender();
  },
  progReplace: () => { const p = progState(); replaceInProgram(p.suggest); },
  progReplaceEx: async el => {
    const n = el.dataset.n;
    if (!(await ask('The next option takes its place from the next session. You can bring it back in Change answers.', { title: `Replace ${n}?`, ok: 'Replace' }))) return;
    replaceInProgram(n);
  },
  pfUnavoid: el => { ui.progForm.avoid = ui.progForm.avoid.filter(x => x !== el.dataset.v); rerender(); },
  progKeep: () => { const p = progState(); setMeta('program', { ...p, kept: [...(p.kept || []), p.suggest], suggest: null }); rerender(); },
  rmPlan: el => { draft.exIds.splice(+el.dataset.i, 1); saveDraft(); rerender(); },
  copyLast: el => {
    const s = S.sessions.find(x => x.id === el.dataset.id);
    draft.exIds = s.entries.map(e => e.exId).filter(exById);
    saveDraft(); rerender();
  },
  openPicker: el => { ui.picker = { mode: el.dataset.mode, sid: el.dataset.id, q: '' }; openSheet(); rerender(); focusPicker(); },
  closePicker: () => closeSheet(),
  pick: el => {
    const id = el.dataset.id;
    if (ui.picker.mode === 'progress') { ui.progEx = id; closeSheet(); return; }
    if (ui.picker.mode === 'plan') {
      const i = draft.exIds.indexOf(id);
      if (i >= 0) draft.exIds.splice(i, 1); else draft.exIds.push(id);
      saveDraft();
      rerender(); focusPicker(false);
    } else {
      const s = S.sessions.find(x => x.id === ui.picker.sid);
      addEntry(s, id);
      save('sessions', s); closeSheet();
    }
  },
  createEx: () => {
    const e = classify(ui.picker.q.trim());
    save('exercises', e);
    actions.pick({ dataset: { id: e.id } });
    toast('Created. Adjust details in More → Exercises.');
  },
  startSession: () => {
    if (!draft.location || !draft.exIds.length) return;
    const s = { id: uid(), start: nowIso(), end: null, location: draft.location, sleep: draft.sleep, entries: [], status: 'active', source: 'app' };
    draft.exIds.forEach(id => addEntry(s, id));
    if (draft.program) {
      s.program = { ...draft.program, planned: [...draft.exIds] };
      if (s.program.deload) s.entries.forEach(e => { e.sets = e.sets.slice(0, deloadSets(e.sets.length)); });
    }
    save('sessions', s);
    draft = null; setMeta('draft', null);
    goReplace(`#/workout/${s.id}`);
  },
  addSet: el => withEntry(el, (s, e) => { e.sets.push({ drop: [] }); }),
  rmSet: el => withEntry(el, (s, e) => { e.sets.splice(+el.dataset.s, 1); }),
  addDrop: el => withEntry(el, (s, e) => { const st = e.sets[+el.dataset.s]; (st.drop = st.drop || []).push(sides(exById(e.exId)) ? { w: null, rR: null, rL: null } : { w: null, r: null }); }),
  rmDrop: el => withEntry(el, (s, e) => { e.sets[+el.dataset.s].drop.splice(+el.dataset.d, 1); }),
  done: el => withEntry(el, (s, e) => {
    const si = +el.dataset.s, st = e.sets[si];
    if (st.doneAt) { delete st.doneAt; return; }
    const d = setDefaults(s, e, si);
    for (const k of ['w', 'r', 'rL', 'rR', 'sec', 'secL', 'secR', 'm']) if (st[k] == null && d[k] != null) st[k] = d[k];
    st.doneAt = Date.now();
    const ex = exById(e.exId);
    if (livePbs(s, e, ex)[si]) toast(`Personal best · ${setText(st, ex)}`);
  }),
  emv: el => withSession(s => {
    const i = +el.dataset.i, j = i + +el.dataset.d;
    if (j < 0 || j >= s.entries.length) return;
    [s.entries[i], s.entries[j]] = [s.entries[j], s.entries[i]];
    s.entries.forEach((e, k) => { e.order = k; });
  }),
  erm: async el => {
    const s0 = S.sessions.find(x => x.id === current.args[0]);
    const e = s0?.entries[+el.dataset.i];
    if (!e) return;
    if (e.sets.some(x => x.doneAt) && !(await ask('Its logged sets are removed too.', { title: 'Remove this exercise?', ok: 'Remove', danger: true }))) return;
    withSession(s => { s.entries.splice(+el.dataset.i, 1); s.entries.forEach((x, k) => { x.order = k; }); });
  },
  finish: async el => {
    const s = S.sessions.find(x => x.id === el.dataset.id);
    cleanSession(s);
    if (!s.entries.length) { if (await ask('No sets were logged.', { title: 'Discard this session?', ok: 'Discard', danger: true })) { remove('sessions', s.id); goTab('#/'); } else rerender(); return; }
    s.status = 'done'; s.end = nowIso();
    s.entries.forEach(e => { if (e.rest == null) e.rest = DEFAULT_REST; });
    save('sessions', s);
    // A program day counts as done when at least half of that day's exercises have logged sets (1–2 changed or left out
    // is fine). Otherwise (e.g. a mobility session after removing the day's exercises) it is a free session: the program waits.
    let msg = 'Session saved';
    if (s.program && !s.program.free && progState()) {
      const day = s.program.dayIds || s.program.planned;
      const done = day.filter(id => s.entries.some(e => e.exId === id && countedSets(e, exById(id) || {}) > 0)).length;
      if (day.length && done >= Math.ceil(day.length / 2)) { setMeta('program', { ...progState(), next: s.program.day + 1 }); adaptProgram(); }
      else { s.program = { ...s.program, free: true }; save('sessions', s); msg = `Session saved · Program #${(programNow()?.today ?? s.program.day) + 1} is still next`; }
    }
    ui.justFinished = s.id;
    goReplace(`#/session/${s.id}`);
    toast(msg);
  },
  saveEdit: el => {
    const s = S.sessions.find(x => x.id === el.dataset.id);
    cleanSession(s);
    save('sessions', s);
    goBack(`#/session/${s.id}`);
  },
  discard: async el => { if (await ask('Logged sets will be lost.', { title: 'Discard this session?', ok: 'Discard', danger: true })) { remove('sessions', el.dataset.id); goTab('#/'); } },
  delSession: async el => { if (await ask('This cannot be undone.', { title: 'Delete this session?', ok: 'Delete', danger: true })) { remove('sessions', el.dataset.id); if (photoOf(el.dataset.id)) remove('photos', el.dataset.id); goBack('#/history'); } },
  saveRun: () => {
    const r = ui.runEdit;
    readRunInputs(r);
    const isNew = location.hash === '#/run/new';
    if (r.sport && r.sport !== 'run') {
      if (!r.durSec) { tell('Duration is needed.'); return; }
      const a = { id: r.id, date: r.date, sport: r.sport, setting: r.setting || null, durSec: r.durSec, dist: r.dist > 0 ? r.dist : null, avgHr: r.avgHr ?? null, rpe: r.rpe ?? null, location: r.location || null, notes: r.notes || '', ...(r.source ? { source: r.source } : {}) };
      save('activities', a);
      ui.runDraft = null; ui.runEdit = null;
      toast(r.sport === 'bike' ? 'Bike ride saved' : 'Swim saved');
      if (isNew) goTab('#/'); else goBack('#/history');
      return;
    }
    if (!r.distKm || !r.durSec) { tell('Distance and duration are needed.'); return; }
    const { sport, setting, dist, ...run } = r;
    save('runs', run);
    ui.runDraft = null; ui.runEdit = null;
    toast('Run saved');
    // A new run gets its own summary with a positive line; Back from there goes Home, not to the form.
    if (isNew) goReplace(`#/rundone/${r.id}`); else goBack('#/history');
  },
  runDone: () => goTab('#/'),
  delAct: async el => { if (await ask('This cannot be undone.', { title: 'Delete this entry?', ok: 'Delete', danger: true })) { remove('activities', el.dataset.id); goBack('#/history'); } },
  delRun: async el => { if (await ask('This cannot be undone.', { title: 'Delete this run?', ok: 'Delete', danger: true })) { remove('runs', el.dataset.id); if (photoOf(el.dataset.id)) remove('photos', el.dataset.id); goBack('#/history'); } },
  viewPhoto: el => { ui.photoView = el.dataset.id; openSheet(); rerender(); },
  closePhoto: () => closeSheet(),
  removePhoto: async el => { if (!(await ask('', { title: 'Remove this photo?', ok: 'Remove', danger: true }))) return; remove('photos', el.dataset.id); closeSheet(); toast('Photo removed'); },
  // Replaces pull-to-refresh: ask the browser to look for a new sw.js (~1 KB). A new version installs and the
  // existing 'controllerchange' listener reloads the app once (never while a session or run is being logged).
  checkUpdate: async () => {
    if (!navigator.onLine) { toast('No internet. Try again when you\'re online.'); return; }
    const reg = swReg || (navigator.serviceWorker ? await navigator.serviceWorker.getRegistration() : null);
    if (!reg) { toast('Updates are not available here.'); return; }
    toast('Checking…');
    try { await reg.update(); } catch (e) { toast('No internet. Try again when you\'re online.'); return; }
    if (reg.installing || reg.waiting) { toast('Updating…'); return; }
    toast(`You're on the latest version (${APP_VERSION})`);
  },
  // One tap → Android share sheet (Gmail, Drive, WhatsApp…). Falls back to saving the file if sharing is not available.
  shareBackup: async () => {
    const { name, json } = backupFile();
    // Chrome on Android only shares certain file types; .json is not one of them, plain text is.
    // The content is unchanged, and Restore accepts both .txt and .json.
    const file = new File([json], name.replace(/\.json$/, '.txt'), { type: 'text/plain' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: 'Lift Run Journey backup' });
        await setMeta('lastBackup', nowIso());
        toast('Backup shared'); rerender();
      } catch (e) {
        if (e && e.name !== 'AbortError') { downloadFile(name, json, 'application/json'); await setMeta('lastBackup', nowIso()); toast(`Sharing failed (${e.name}), saved to phone instead`); rerender(); }
      }
      return;
    }
    downloadFile(name, json, 'application/json');
    await setMeta('lastBackup', nowIso());
    toast('Saved to Downloads. Move it off the phone (email/Drive).'); rerender();
  },
  exportJson: async () => {
    const { name, json } = backupFile();
    downloadFile(name, json, 'application/json');
    await setMeta('lastBackup', nowIso());
    toast('Backup saved to Downloads'); rerender();
  },
  exportCsv: () => {
    const rows = [];
    for (const s of [...doneSessions()].sort((a, b) => (a.start < b.start ? -1 : 1))) {
      s.entries.forEach(e => {
        const ex = exById(e.exId);
        if (!ex) return;
        e.sets.forEach((st, i) => {
          const base = { date: s.start.slice(0, 10), time: s.start.slice(11), location: s.location, sleep_h: s.sleep ?? '', work_h: s.location === 'Offshore' ? 12 : 0, exercise: ex.name, kind: ex.kind, group: ex.group, load: ex.load, order: e.order + 1, set: i + 1 };
          rows.push({ ...base, drop: 0, weight_kg: st.w ?? '', reps: st.r ?? '', reps_right: st.rR ?? '', reps_left: st.rL ?? '', sec: st.sec ?? st.secR ?? '', sec_left: st.secL ?? '', metres: st.m ?? '', reps_in_tank: st.rir ?? '', rpe: st.rpe ?? '', rest_sec: e.rest ?? '', note: e.note || '' });
          (st.drop || []).forEach(d => rows.push({ ...base, drop: 1, weight_kg: d.w ?? '', reps: d.r ?? '', reps_right: d.rR ?? '', reps_left: d.rL ?? '', sec: '', sec_left: '', metres: '', reps_in_tank: '', rpe: '', rest_sec: '', note: '' }));
        });
      });
    }
    const stamp = today();
    downloadFile(`lift-run-journey-sets-${stamp}.csv`, toCSV(rows), 'text/csv');
    const runs = [...S.runs].sort((a, b) => (a.date < b.date ? -1 : 1)).map(r => ({ date: r.date.slice(0, 10), time: r.date.slice(11), type: r.type, race: r.raceName || '', distance_km: r.distKm, duration_sec: r.durSec, pace_sec_per_km: r.distKm ? Math.round(r.durSec / r.distKm) : '', avg_hr: r.avgHr ?? '', rpe: r.rpe ?? '', location: r.location ?? '', sleep_h: r.sleep ?? '', work_h: r.location === 'Offshore' ? 12 : r.location ? 0 : '', notes: r.notes || '' }));
    setTimeout(() => downloadFile(`lift-run-journey-runs-${stamp}.csv`, toCSV(runs), 'text/csv'), 600);
    if (S.activities.length) {
      const acts = [...S.activities].sort((a, b) => (a.date < b.date ? -1 : 1)).map(a => ({ date: a.date.slice(0, 10), time: a.date.slice(11), sport: a.sport, where: a.setting || '', distance: a.dist ?? '', unit: a.sport === 'swim' ? 'm' : 'km', duration_sec: a.durSec ?? '', avg_hr: a.avgHr ?? '', rpe: a.rpe ?? '', location: a.location ?? '', notes: a.notes || '' }));
      setTimeout(() => downloadFile(`lift-run-journey-bike-swim-${stamp}.csv`, toCSV(acts), 'text/csv'), 1200);
    }
    toast(S.activities.length ? 'CSV exported (sets + runs + bike/swim)' : 'CSV exported (sets + runs)');
  },
  newEx: () => { const e = classify('New exercise ' + (S.exercises.length + 1)); save('exercises', e); go(`#/exercise/${e.id}`); },
  editRace: el => { ui.raceEdit = { ...S.races.find(r => r.id === el.dataset.id) }; rerender(); },
  cancelRace: () => { ui.raceEdit = null; rerender(); },
  saveRace: () => {
    const v = id => document.getElementById(id).value.trim();
    const r = { id: ui.raceEdit?.id || uid(), name: v('rcName'), date: v('rcDate'), distKm: num(v('rcDist')), targetSec: parseDur(v('rcTarget')), resultSec: parseDur(v('rcResult')) };
    if (!r.name || !r.date || !r.distKm) { tell('Name, date and distance are needed.'); return; }
    save('races', r); ui.raceEdit = null; toast('Race saved'); rerender();
  },
  delRace: async el => { if (await ask('', { title: 'Delete this race?', ok: 'Delete', danger: true })) { remove('races', el.dataset.id); ui.raceEdit = null; rerender(); } },
  saveBw: () => {
    const kg = num(document.getElementById('bwKg').value), date = document.getElementById('bwDate').value;
    if (!kg || !date) return;
    save('bodyweight', { id: uid(), date, kg }); toast('Saved'); rerender();
  },
  delBw: el => { remove('bodyweight', el.dataset.id); rerender(); },
  doImport: async () => {
    const h = ui.hevy;
    await db.putMany('exercises', h.exercises); S.exercises.push(...h.exercises);
    await db.putMany('sessions', h.sessions); S.sessions.push(...h.sessions);
    await db.putMany('runs', h.runs); S.runs.push(...h.runs);
    const acts = h.activities || [];
    await db.putMany('activities', acts); S.activities.push(...acts);
    ui.hevy = null;
    toast(`Imported ${h.sessions.length} sessions and ${h.runs.length} runs${acts.length ? `, ${acts.length} bike/swim` : ''}`);
    goTab('#/history');
  },
  cancelImport: () => { ui.hevy = null; rerender(); },
};

// Full backup as JSON (built from memory so the share sheet opens straight from the tap).
function backupFile() {
  const data = {};
  for (const s of STORES) data[s] = s === 'meta' ? Object.entries(S.meta).filter(([k]) => k !== 'lastBackup').map(([id, value]) => ({ id, value })) : S[s];
  const name = `lift-run-journey-backup-${nowIso().replace(':', '')}.json`;
  return { name, json: JSON.stringify({ app: 'lift-run-journey', version: 1, appVersion: APP_VERSION, exportedAt: new Date().toISOString(), data }) };
}

function addEntry(s, exId) {
  const ex = exById(exId);
  const position = s.entries.length;
  const learned = learnFactors(recSessions(), S.exercises);
  const rec = recommend(ex, { location: s.location, sleep: s.sleep, start: s.start, position }, { sessions: recSessions(), runs: S.runs, activities: S.activities, learned });
  const n = rec.kind === 'rec' ? rec.sets : rec.kind === 'last' && rec.last ? rec.last.sets.length : 2;
  s.entries.push({ exId, order: position, target: rec.kind === 'none' ? null : rec, sets: Array.from({ length: Math.max(1, n) }, () => ({ drop: [] })), note: '', rest: ex.rest ?? DEFAULT_REST, restFrom: ex.rest != null ? 'last' : 'default' });
}

// Drop empty sets (never ticked and no values) and empty exercises.
function cleanSession(s) {
  const has = st => st.doneAt || ['w', 'r', 'rL', 'rR', 'sec', 'secL', 'secR', 'm'].some(k => st[k] != null);
  s.entries.forEach(e => { e.sets = e.sets.filter(has); e.sets.forEach(st => { st.drop = (st.drop || []).filter(d => ['w', 'r', 'rL', 'rR'].some(k => d[k] != null)); }); });
  s.entries = s.entries.filter(e => e.sets.length);
  s.entries.forEach((e, k) => { e.order = k; });
}

function withSession(fn) {
  const s = S.sessions.find(x => x.id === current.args[0]);
  if (!s) return;
  fn(s);
  save('sessions', s);
  rerender();
}
function withEntry(el, fn) { withSession(s => fn(s, s.entries[+el.dataset.e])); }

function readRunInputs(r) {
  document.querySelectorAll('[data-run]').forEach(inp => {
    const k = inp.dataset.run, v = inp.value;
    if (k === 'distKm') r.distKm = num(v);
    else if (k === 'dist') r.dist = num(v);
    else if (k === 'durSec') r.durSec = parseDur(v);
    else if (k === 'avgHr') r.avgHr = num(v);
    else r[k] = v;
  });
}

function focusPicker(select = true) {
  const q = document.getElementById('pickq');
  if (q && select) q.focus();
}

// ---------- global events ----------
document.addEventListener('click', ev => {
  if (chartTap(ev)) return;
  const a = ev.target.closest('a[href^="#/"]');
  if (a) {
    ev.preventDefault();
    const h = a.getAttribute('href');
    if (TABS.includes(h)) goTab(h); else go(h);
    return;
  }
  const el = ev.target.closest('[data-act]');
  if (!el) return;
  const fn = actions[el.dataset.act];
  if (fn) { ev.preventDefault(); fn(el); }
});

document.addEventListener('input', ev => {
  const el = ev.target;
  if (el.id === 'pickq') {
    ui.picker.q = el.value;
    const pos = el.selectionStart;
    rerender();
    const q = document.getElementById('pickq');
    q.focus(); q.setSelectionRange(pos, pos);
    return;
  }
  if (el.dataset.run && current?.fn === routes.run) {
    readRunInputs(ui.runEdit);
    updateRunHero(ui.runEdit);
    return;
  }
  if (el.dataset.e != null && current?.fn === routes.workout) {
    const s = S.sessions.find(x => x.id === current.args[0]);
    const e = s.entries[+el.dataset.e];
    if (el.dataset.f === 'note') { e.note = el.value; saveSoon('sessions', s); return; }
    if (el.dataset.f === 'rest') {
      const sec = parseRest(el.value);
      if (sec > 600) return; // more than 10 minutes is a typo, not a rest
      if (sec) { e.rest = sec; e.restFrom = 'chosen'; const ex = exById(e.exId); ex.rest = sec; save('exercises', ex); saveSoon('sessions', s); }
      return;
    }
    const st = e.sets[+el.dataset.s];
    const target = el.dataset.d != null ? st.drop[+el.dataset.d] : st;
    const v = num(el.value);
    target[el.dataset.f] = el.dataset.f === 'w' || el.dataset.f === 'm' || v == null ? v : Math.round(v);
    saveSoon('sessions', s);
  }
});

// Show the parsed duration as h:mm:ss once the field is left, so a typo is visible right away.
document.addEventListener('focusout', ev => {
  const el = ev.target;
  if (el.dataset && el.dataset.run === 'durSec' && ui.runEdit) el.value = ui.runEdit.durSec ? fmtDur(ui.runEdit.durSec) : el.value;
});


// ---------- boot ----------
(async function boot() {
  try {
    await load();
    requestPersistence();
    // Make Home the bottom of the history stack, so Back always ends on Home and then leaves the app.
    if (!history.state || history.state.d == null) {
      const start = location.hash && location.hash !== '#' ? location.hash : '#/';
      history.replaceState({ d: 0 }, '', '#/');
      if (start !== '#/') history.pushState({ d: 1 }, '', start);
    }
    route();
  } catch (e) {
    $app().innerHTML = `<main><p>Could not open storage: ${esc(e.message)}</p></main>`;
  }
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    // The very first install (fresh phone) only takes control; every later new version reloads once.
    let hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').then(r => { swReg = r; }).catch(() => {});
    // New version installed: reload, but never in the middle of logging a session.
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) { hadController = true; return; }
      if (current?.fn === routes.workout || current?.fn === routes.run) toast('Update ready. It applies next time you open the app.');
      else location.reload();
    });
  }
})();
