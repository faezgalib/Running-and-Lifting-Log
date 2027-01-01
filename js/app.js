import { recover, busy, db, box, STORES, requestPersistence } from './db.js';
import {
  uid, esc, checkBackup, isoDate, isoDateTime, parseLocal, fmtDate, fmtShort, fmtTime, fmtDur, parseDur, parseRest, fmtPace,
  num, fmtKg, e1rm, daysBetween, downloadFile, toCSV,
} from './util.js';
import { classify, STARTER, GROUPS, defaultStep, effStep, ADDED_V24, ADDED_V213, ADDED_V30, ADDED_V44, ADDED_V57, ALIASES } from './seed.js';
import { recommend, learnFactors, repsOf, workingSets, entryBest, heaviestSet, setsLine, sessionVerdict, bestBefore, pbSets, runVerdict, targetHits, isCarry, carryText, unitsOf } from './recommend.js';
import { convertHevy } from './hevy.js';
import { lineChart, compareChart, chartTap } from './charts.js';
import { muscleVolume, muscleFigure, shadeLegend, musclesOf, mainMuscles, MUSCLE_NAMES } from './muscles.js';
import { searchExercises } from './search.js';
import { overview, cumulative, compareFrom, countedSets, GROUPS_SHOWN, whereLabel } from './overview.js';
import {
  generate as genProgram, PRIORITIES, EQUIPMENT, MACHINES, SPLIT_OPTIONS, defaultSplit, SLOTS_BY_SETS, NAME as MUSCLE_LABEL,
  programWeek, isDeloadWeek, deloadSets, setsHabit, adaptPace, skippedTwice, strengthLifts, cycleOf, CYCLE_WEEKS, paceLock, replaceInLock, removeFromLock, moveInLock, optionsFor, MULTI_PRESS,
} from './program.js';
import { CLOUD, getAccount, setAccount, checkLogin, signOut, people, samePerson } from './cloud.js';
import { startSync, syncNow, saved, isFilled } from './sync.js';

// ---------- state ----------
const S = { exercises: [], sessions: [], runs: [], races: [], bodyweight: [], meta: {}, activities: [] };
let draft = null;          // plan being built
let ui = { paceView: 'outdoor', histFilter: 'all', progEx: null, progMetric: 'top', openWhy: {}, hevy: null, picker: null };
// Shown in More. Major.minor: big redesigns bump the major (v3.0), everything else the minor (v2.1, v2.2…).
const APP_VERSION = 'v5.7';
let swReg = null; // service worker registration, used by More → Check for updates
const LOCS = ['Home', 'Gym', 'Offshore'];
const SLEEP = [[4, '≤4'], [5, '5'], [6, '6'], [7, '7'], [8, '8+']];
const RUN_TYPES = ['Easy', 'Tempo', 'Interval', 'Long', 'Race', 'Treadmill'];
// Bike and swim: log only (no records, charts or races). Kept in their own store so running km and pace never mix with them.
const SPORTS = {
  bike: { noun: 'bike ride', settings: ['Indoor', 'Outdoor'], unit: 'km', rateLbl: 'average km/h' },
  swim: { noun: 'swim', settings: ['Pool', 'Open water'], unit: 'm', rateLbl: 'pace per 100 m' },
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
  const done = [...(S.meta.migrations || [])], before = done.length;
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
  if (done.length !== before) await setMeta('migrations', done);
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
  // The id comes from the name, so two phones of one account that both add it end up with one exercise, not two.
  const added = n => { const e = classify(n), id = `std-${n.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`; return exById(id) ? e : { ...e, id }; };
  const missing = [...ADDED_V24, ...ADDED_V213, ...ADDED_V30, ...ADDED_V44, ...ADDED_V57].filter(n => !byName(n)).map(added);
  if (missing.length) { S.exercises.push(...missing); await db.putMany('exercises', missing); }
  // v5.7: an older Farmers Walk (made by hand or by a Hevy import) was weight + reps. Without any reps logged it becomes a carry.
  const walk = byName('Farmers Walk');
  if (walk?.format === 'wr') {
    const sets = S.sessions.flatMap(s => s.entries.filter(e => e.exId === walk.id).flatMap(e => e.sets));
    if (!sets.some(x => x.r > 0 || x.rR > 0 || x.rL > 0)) { Object.assign(walk, { format: 'carry', unilateral: false, perSide: false, by: sets.some(x => x.sec > 0) && !sets.some(x => x.m > 0) ? 'sec' : 'm' }); await db.put('exercises', walk); }
  }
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
  const p = db.put(store, obj);
  return store === 'photos' ? p : p.catch(notSaved);
};
const remove = (store, id) => { S[store] = S[store].filter(x => x.id !== id); return db.del(store, id).catch(notSaved); };
const setMeta = (k, v) => { S.meta[k] = v; return db.setMeta(k, v).catch(notSaved); };
// The phone refused the change. It is still written down (js/db.js) and is saved when the app starts again.
const notSaved = e => { console.warn('save', e?.message); toast('Not saved yet. Close the app and open it again.'); };

let saveTimer;
let saveNow = null;
// Leaving the app: a number typed just now is saved at once.
document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow?.(); });
window.addEventListener('pagehide', () => saveNow?.());
const saveSoon = (store, obj) => { clearTimeout(saveTimer); saveNow = () => { clearTimeout(saveTimer); saveNow = null; save(store, obj); }; saveTimer = setTimeout(saveNow, 300); };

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
// Location: plain grey text everywhere. Places have no colour of their own.
const locBadge = l => (l ? `<span class="badge">${esc(l)}</span>` : '');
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
  user: 'M8 8a4 4 0 1 0 8 0a4 4 0 1 0-8 0M4.5 20.5c.8-4 3.8-6 7.5-6s6.7 2 7.5 6', users: 'M5.5 8.5a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0-7 0M2.5 19.5c.7-3.5 3.2-5.2 6.5-5.2s5.8 1.7 6.5 5.2M15.5 5.3a3.5 3.5 0 0 1 0 6.400M18 14.8c1.900.7 3.100 2.3 3.5 4.7', out: 'M10 4H5v16h5M9.5 12H20M16 8l4 4-4 4',
  bike: 'M2 17a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0-7 0M15 17a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0-7 0M5.5 17l3.5-8h6l3.5 8M9 9l3.2 8H5.5M15 9l-1.2-3.2H11.5',
  swim: 'M2 18.5c2 0 2-1.5 4-1.5s2 1.5 4 1.5 2-1.5 4-1.5 2 1.5 4 1.5 2-1.5 4-1.5M4.5 13.5l5.5-4 3.5 3 3.5-2.5M16 6.5a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0-3.2 0',
};
const icon = (name, size = 18, sw = 2) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[name]}"/>${name === 'cam' ? '<circle cx="12" cy="13" r="3.5"/>' : ''}</svg>`;
const BACK = icon('back', 24, 2), UP = icon('up', 15, 2.2), DOWN = icon('down', 15, 2.2), XX = icon('x', 15, 2.2);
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
const chips = (name, opts, val) => `<div class="chips">${opts.map(([v, label]) => `<button class="chip ${String(v) === String(val) ? 'on' : ''}" data-act="chip" data-name="${esc(name)}" data-val="${esc(v)}">${esc(label)}</button>`).join('')}</div>`;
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

// Returns HTML; the values in it are escaped here.
function fmtSet(s, ex) {
  const side = (l, r, u) => (l != null || r != null ? `R ${esc(r ?? '–')}${u} · L ${esc(l ?? '–')}${u}` : null);
  let out;
  if (ex.format === 'hold') out = (sides(ex) && side(s.secL, s.secR, 's')) || `${esc(s.sec ?? '–')}s`;
  else if (ex.format === 'dist') out = `${esc(s.m ?? '–')} m`;
  else if (isCarry(ex)) out = `${s.w != null ? `${fmtKg(s.w)} kg × ` : ''}${esc(carryText(s))}`;
  else {
    const reps = (sides(ex) && side(s.rL, s.rR, '')) || `${esc(s.r ?? '–')}`;
    out = ex.format === 'wr' && s.w != null ? `${fmtKg(s.w)} × ${reps}` : `${reps} reps`;
  }
  const dropReps = d => (d.rL != null || d.rR != null ? `R${esc(d.rR ?? '–')}/L${esc(d.rL ?? '–')}` : `${esc(d.r ?? '–')}`);
  if (s.drop && s.drop.length) out += ` <span class="muted">→ ${s.drop.map(d => `${fmtKg(d.w)}×${dropReps(d)}`).join(' → ')}</span>`;
  return out;
}

const exName = ex => `<button class="exname" data-act="showHist" data-id="${esc(ex.id)}">${esc(ex.name)}</button>`;

// HTML too, like fmtSet.
function lastText(last, ex) {
  if (!last) return 'No history yet.';
  return `Last (${fmtShort(last.date)}, ${esc(last.location)}): ${last.sets.map(s => fmtSet(s, ex)).join(', ')}`;
}

// ---------- shared pieces ----------
const headTab = title => `<header class="top tab"><h1>${title}</h1></header>`;
const headSub = (title, h, lead = '') => `<header class="top sub"><button class="back" data-act="back" data-h="${h}" aria-label="Back">${BACK}</button><h1>${title}</h1>${lead ? `<p class="lead">${lead}</p>` : ''}</header>`;
const even = (name, opts, val) => chips(name, opts, val).replace('class="chips"', 'class="chips even"');
const segS = (name, opts, val) => seg(name, opts, val).replace('class="seg"', 'class="seg sm"');
const sleepTxt = h => (h >= 8 ? '8+' : h <= 4 ? '≤4' : h);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const LOGO = '<svg viewBox="0 0 352 262" aria-hidden="true"><g fill="var(--accent)"><rect x="30" y="61" width="292" height="32" rx="16"/><rect x="4" y="31" width="28" height="92" rx="12"/><rect x="40" y="4" width="37" height="146" rx="14"/><rect x="275" y="4" width="37" height="146" rx="14"/><rect x="320" y="31" width="28" height="92" rx="12"/></g><path class="zig" d="M14 230 L114 203 L204 247 L338 208" fill="none" stroke="var(--run)" stroke-width="24" stroke-linejoin="round" stroke-linecap="round"/></svg>';

// A number that rolls like an odometer from one value to the next. The label for screen readers is set by the caller.
// Each cell is as wide as its final digit, so the number stands exactly where plain text would.
// zero: count up from a visible 0 (Home) instead of from nothing.
function odo(from, to, delay = 0, zero = false) {
  const t = String(to), dp = (t.split('.')[1] || '').length;
  const f = (Math.floor(from * 10 ** dp + 1e-6) / 10 ** dp).toFixed(dp).padStart(t.length, ' ').slice(-t.length);
  const cells = '<i>&nbsp;</i>' + [...'01234567890123456789'].map(d => `<i>${d}</i>`).join('');
  let col = [...t].filter(c => /\d/.test(c)).length;
  return `<span class="odo" aria-hidden="true">${[...t].map((c, k) => {
    if (!/\d/.test(c)) return `<span class="p">${c}</span>`;
    col--;
    const blank = !/\d/.test(f[k]) || (from === 0 && !zero && k < f.length && f.slice(0, k + 1).trim().replace(/[0.]/g, '') === '');
    const start = blank ? 0 : +f[k] + 1, end = +c + 1 + (!blank && +c < +f[k] ? 10 : 0);
    return `<span class="c"><span class="gz">${c}</span><span class="s" style="transform:translateY(-${(start * 1.2).toFixed(1)}em);transition-delay:${(delay + col * .09).toFixed(2)}s" data-end="${end}">${cells}</span></span>`;
  }).join('')}</span>`;
}
// Rolls only on the first drawing of a page; plain digits otherwise.
const rollNum = (from, to, delay = 0) => (FR ? odo(from, to, delay) : String(to));
function roll() {
  const els = document.querySelectorAll('.odo .s[data-end]');
  if (els.length) requestAnimationFrame(() => requestAnimationFrame(() => els.forEach(e => { e.style.transform = `translateY(-${(e.dataset.end * 1.2).toFixed(1)}em)`; })));
}
const rise = (txt, cls = '', d0 = .35) => `<span class="rise">${txt.split(' ').map((w, i) => `<span><span class="${cls}" style="--d:${(d0 + i * .09).toFixed(2)}s">${esc(w)}</span></span>`).join(' ')}</span>`;

// Plates: mint up (lifting), blue down (cardio). cols: [{ u, d, label, cls, attr }], u and d from 0 to 1.
const plates = (cols, { cls = '', extra = '' } = {}) => `<div class="plates ${cls}" style="--n:${cols.length}">${extra}${cols.map((c, k) => {
  const h = v => (v > 0 ? `<i style="height:${Math.max(12, v * 100).toFixed(0)}%"></i>` : '');
  const tag = c.attr ? 'button' : 'div';
  return `<${tag} class="pc ${c.cls || ''}" style="--k:${k}" ${c.attr || ''}><span class="u">${h(c.u)}</span><span class="d">${h(c.d)}</span>${c.label != null ? `<em>${c.label}</em>` : ''}</${tag}>`;
}).join('')}</div>`;

// The barbell: one plate per exercise on each side, first exercise in the middle. Every set done fills its plate.
// ps: [{ f: part done 0..1, from: part done before the last tap, pb }]. size: 'sm' session header, 'md' session page, 'big' report.
const BAR = { sm: { half: 74, p: 10, g: 2, rod: 20, more: 5 }, md: { half: 148, p: 22, g: 3, rod: 46, more: 12 }, big: { half: 141, p: 24, g: 3, rod: 54, more: 14 } };
function barbell(ps, size = 'sm') {
  const b = BAR[size], n = Math.max(1, ps.length), p = Math.min(b.p, (b.half - b.p) / n - b.g), step = Math.min(.07, .4 / n);
  const side = () => ps.map((x, i) => `<i class="${x.pb ? 'pb' : ''} ${x.from != null ? 'new' : ''} ${x.from != null && x.f === 1 ? 'full' : ''}" style="--s:${(1 - i * step).toFixed(2)};--k:${i}">${x.f > 0 ? `<u style="height:${(x.f * 100).toFixed(1)}%;--f0:${((x.from || 0) / x.f).toFixed(3)}"></u>` : ''}</i>`).join('');
  return `<div class="bar ${size} ${ps.some(x => x.f > 0) ? '' : 'empty'}" style="--p:${p.toFixed(1)}px;--g:${b.g}px;--rod:${b.rod + Math.max(0, 7 - n) * b.more}px" aria-hidden="true"><div class="L">${side()}<span class="tip"></span></div><span class="rod"></span><div class="R">${side()}<span class="tip"></span></div></div>`;
}
function sessionPlates(s, tapped = null) {
  let done = 0, total = 0;
  const list = s.entries.map((e, ei) => {
    const ex = exById(e.exId), n = e.sets.length; if (!ex) return null;
    const d = s.status === 'done' ? n : e.sets.filter(x => x.doneAt).length;
    done += d; total += n;
    return { f: n ? d / n : 0, pb: Object.keys(livePbs(s, s.status === 'done' ? { ...e, sets: e.sets.map(x => ({ ...x, doneAt: 1 })) } : e, ex)).length > 0, from: tapped === ei && n ? (d - 1) / n : null };
  }).filter(Boolean);
  return { done, total, list };
}

// ---------- router ----------
const routes = {};
function route() {
  const [path, ...args] = (location.hash.slice(2) || '').split('/');
  // On Cloudflare nothing but the login and its Privacy page opens until someone has signed in on this phone.
  const fn = locked() ? (path === 'privacy' ? routes.privacy : routes.login) : ui.arrive ? routes.arrive : ui.choose ? routes.choose : routes[path] || routes[''];
  if (path !== 'run') { ui.runEdit = null; }
  if (path !== 'races') ui.raceEdit = null;
  if (path !== 'people') ui.people = null;
  if (path !== 'program') { ui.progForm = null; ui.progMachines = false; ui.progDay = null; }
  ui.progOpen = null; ui.planOpen = null;
  if (path !== 'session' || args[0] !== ui.justFinished) ui.justFinished = null; // the "You nailed it" line shows once, right after Finish
  ui.picker = null; ui.hist = null; ui.photoView = null; ui.daySheet = null; ui.swap = null; ui.homeDay = null; ui.wkSel = null; ui.mview = null;
  render(fn, args, restoreY == null);
  window.scrollTo(0, restoreY != null ? restoreY : 0);
  restoreY = null;
}
let restoreY = null; // set by Back so a list reopens where you left it
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
// Remember the scroll position of the page we are leaving, so Back can return to it.
const rememberY = () => { if (history.state) history.replaceState({ ...history.state, y: window.scrollY }, '', location.hash || '#/'); };
let current = null;
let FR = false; // true while drawing a page for the first time: charts draw, numbers roll. Later taps redraw it still.
function render(fn = current?.fn, args = current?.args || [], first = false) {
  current = { fn, args };
  FR = first || !!ui.fresh; ui.fresh = false;
  const cls = [FR ? 'fresh' : '', first ? 'page' : '', ui.sheetIn ? 'sheetin' : ''].filter(Boolean).join(' ');
  ui.sheetIn = false;
  // Pages with one job and one button (Plan, a new log, the summaries) have no tab bar: the button takes its place.
  // A page that fails says so and keeps the tab bar: the screen never stays on the page before, where every tap and Back seem dead.
  try {
    const solo = !!fn.solo?.(...args);
    $app().className = solo ? 'solo' : '';
    $app().innerHTML = `<main class="${cls}">${fn(...args)}</main>${solo ? '' : nav(fn.tab || '')}`;
    if (fn.after) fn.after(...args);
  } catch (e) {
    console.error(e);
    $app().className = '';
    $app().innerHTML = `<main>${headSub('This page did not open', '#/', 'Your training is safe.')}<p class="muted small">${esc(e.message)} · ${APP_VERSION}</p></main>${nav('')}`;
  }
  roll();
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
  sheetOpen = true; ui.sheetIn = true;
  history.pushState({ d: depth() + 1, sheet: 1 }, '', location.hash || '#/');
}
function closeSheet() {
  ui.picker = null; ui.hist = null; ui.photoView = null; ui.daySheet = null; ui.swap = null;
  if (sheetOpen) { sheetOpen = false; ignorePop++; history.back(); }
  rerender();
}
// Leaving the page while a sheet is open: forget the sheet; its history entry is replaced or skipped.
function dropSheet() { if (sheetOpen) { sheetOpen = false; ui.picker = null; ui.hist = null; ui.photoView = null; ui.daySheet = null; ui.swap = null; } }
window.addEventListener('popstate', () => {
  if (dlg) { closeDialog(); return; }
  if (ignorePop) { ignorePop--; return; }
  if (sheetOpen) { sheetOpen = false; ui.picker = null; ui.hist = null; ui.photoView = null; ui.daySheet = null; ui.swap = null; rerender(); return; }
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

// ---------- LOGIN (Cloudflare only) ----------
// acct: who signed in on this phone. acct.out: signed out here, so the app is closed until the same person signs in again.
// A login that ended by itself only sets acctEnded: the app stays open with all its data, and More offers "Sign in again".
let acct = CLOUD ? getAccount() : null, acctEnded = false, loginNote = '', lastCheck = 0;
const locked = () => CLOUD && (!acct || acct.out);
const LOGIN_NOTES = {
  'not-invited': 'This Google account is not on the list yet. Ask the person who sent you the link to add your email.',
  other: 'This phone holds the training of another account. Sign in with the account you used here before.',
  cancelled: 'Sign-in was cancelled.',
  failed: 'Sign-in did not work. Please try again.',
  setup: 'Sign-in is not ready yet. Please try again later.',
};
const TAGLINE = ['Every set.', 'Every kilometer.'];
const GOOGLE_G = '<svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>';
const loginLogo = () => {
  const plate = (x, y, w, h, r, k, from) => `<rect class="pl" style="--k:${k};--x:${from}px" x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}"/>`;
  return `<svg class="lo" viewBox="0 0 352 262" aria-hidden="true"><g fill="var(--accent)"><rect class="rd" x="30" y="61" width="292" height="32" rx="16"/>${plate(40, 4, 37, 146, 14, 2, -130)}${plate(275, 4, 37, 146, 14, 2, 130)}${plate(4, 31, 28, 92, 12, 4, -130)}${plate(320, 31, 28, 92, 12, 4, 130)}</g><path class="zz" d="M14 230 L114 203 L204 247 L338 208" fill="none" stroke="var(--run)" stroke-width="24" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
};
routes.login = function login() {
  return `<div class="login">
    <div class="mid">${loginLogo()}<h1>${rise('Lift Run Journey', '', .95)}</h1>
      <p class="tag" aria-label="${TAGLINE.join(' ')}"><span aria-hidden="true">${[...TAGLINE, TAGLINE.join(' ')].map(t => `<b>${t}</b>`).join('')}</span></p></div>
    <div class="bot">${loginNote ? `<p class="note" role="alert">${LOGIN_NOTES[loginNote] || LOGIN_NOTES.failed}</p>` : ''}
      <button class="google" data-act="signIn">${GOOGLE_G}<span>Continue with Google</span></button>
      <p class="ft">Invite only · <a href="#/privacy">Privacy</a></p></div></div>`;
};
routes.login.solo = () => true;
// The tagline rolls once: first sentence, second sentence, then both, and stays there.
routes.login.after = () => {
  const el = document.querySelector('.login .tag > span');
  const to = i => { el.style.transform = `translateY(-${i * 1.5}em)`; };
  if (!FR || matchMedia('(prefers-reduced-motion: reduce)').matches) { el.style.transition = 'none'; to(TAGLINE.length); return; }
  TAGLINE.forEach((_, i) => setTimeout(() => to(i + 1), 2700 + i * 1250));
};
routes.privacy = function privacy() {
  const part = (h, t) => `<h2>${h}</h2><p>${t}</p>`;
  return `<div class="privacy">${headSub('Privacy', locked() ? '#/' : '#/more', 'Your training is yours.')}
  ${part('What is saved', 'Your workouts, runs, body weight and photos, on your phone and in your account. From Google: your email address and account number, nothing else.')}
  ${part('Who can see it', 'You. The person who runs this app sees when you last used it and how many sessions and runs you log, and is technically able to open what is stored.')}
  ${part('What we never do', 'No ads. No tracking. No selling. Your training is never public.')}
  ${part('Who looks after it', 'A small, invite-only app run by one person. Accounts are stored with Cloudflare.')}
  ${part('Take it or delete it', 'Save a copy any time, in More. To delete your account, ask the person who invited you. Everything is gone within 40 days.')}</div>`;
};
routes.privacy.solo = () => true;

// Someone signed in. A phone that already holds another person's training refuses, so two people never mix.
async function welcome(me) {
  const other = acct && !samePerson(acct, me);
  if (other && isFilled(phoneData())) {
    await signOut();
    loginNote = 'other'; acctEnded = true;
    return false;
  }
  if (other) { await box.wipe(); await load(); }
  acct = { id: me.id, email: me.email, owner: me.owner };
  setAccount(acct);
  acctEnded = false; loginNote = '';
  return true;
}
// Asks the server who is signed in. Without internet nothing changes. Never touches a page where something is being typed.
async function refreshLogin() {
  lastCheck = Date.now();
  const was = locked(), r = await checkLogin();
  if (r.state === 'in') await welcome(r);
  else if (r.state === 'out') acctEnded = true;
  if (was !== locked()) route();
  else if (current && (current.fn === routes.login || current.fn === routes.more) && !dlg) rerender();
  sayNote();
  if (r.state === 'in') syncNow();
}
// On an open app the answer of a failed sign-in is a dialog; on the login page it stands above the button.
function sayNote() { if (loginNote && !locked()) { tell(LOGIN_NOTES[loginNote], 'Not signed in'); loginNote = ''; } }
// Before the first page is drawn: read what the Google page answered, and wait for the server only if nobody has signed in here.
async function startLogin() {
  const back = location.hash.match(/^#\/login\/([a-z-]+)$/);
  if (back) { loginNote = Object.hasOwn(LOGIN_NOTES, back[1]) ? back[1] : 'failed'; history.replaceState(history.state, '', '#/'); }
  if (locked() && !back) { lastCheck = Date.now(); const r = await checkLogin(); if (r.state === 'in') await welcome(r); }
}
// iPhone may finish the login in a window on top of the app: look again when the app comes back to the front.
if (CLOUD) document.addEventListener('visibilitychange', () => { if (!document.hidden && current && (locked() || Date.now() - lastCheck > 3600000)) refreshLogin(); });

// ---------- SAVING TO THE ACCOUNT (Cloudflare only) ----------
const phoneData = () => ({ ...S, program: S.meta.program });
const typing = () => dlg || sheetOpen || document.activeElement?.matches('input, textarea, select');
const CALM = () => [routes[''], routes.history, routes.progress, routes.more, routes.session, routes.arrive, routes.choose]; // pages that may be redrawn by themselves
const SYNC = {
  account: () => (locked() || acctEnded ? null : acct),
  flush: () => saveNow?.(),
  phoneData,
  reload: async () => { ui.runEdit = null; await load(); if (!ui.arrive) route(); },
  ended: () => { refreshLogin(); },
  changed: paintSaved,
  applied: list => {
    const days = () => JSON.stringify([progState()?.next || 0, programNow()?.sessions.map(d => d.items.map(x => x.n))]), before = days();
    const here = current?.fn === routes.workout ? current.args[0] : null, open = here && activeSession()?.id === here;
    for (const { k, id, obj } of list) {
      if (busy(k, id)) continue; // changed here a moment ago: that change is being saved right now and is the later one
      if (k === 'meta') { if (obj) S.meta[id] = obj.value; else delete S.meta[id]; continue; }
      const i = S[k].findIndex(x => x.id === id);
      if (!obj) S[k] = S[k].filter(x => x.id !== id); else if (i >= 0) S[k][i] = obj; else S[k].push(obj);
    }
    // The program moved on or changed on another phone: the next Plan starts from it, unless one is open right now.
    if (draft && (draft.program || !draft.exIds?.length) && current?.fn !== routes.plan && !activeSession() && days() !== before) { draft = null; saveDraft(); }
    // The session on this screen was finished (or deleted) on another phone: do not leave it standing open here.
    if (open && activeSession()?.id !== here) { goReplace(S.sessions.some(s => s.id === here) ? `#/session/${here}` : '#/'); return; }
    if (current && CALM().includes(current.fn) && !typing()) rerender();
  },
  arrive: info => {
    if (!info && !ui.arrive) return;
    const first = !ui.arrive; ui.arrive = info;
    if (first || !info) goTab('#/'); else rerender();
  },
  // Only when both this phone and the account already have training. Never in the middle of a session or a form.
  choose: account => new Promise(resolve => {
    if (!CALM().includes(current?.fn) || typing()) { resolve(null); return; }
    ui.choose = { account, resolve }; goTab('#/');
  }),
};
routes.arrive = function arrive() {
  const a = ui.arrive;
  return `<div class="login arrive"><div class="mid">${loginLogo()}<h1>Welcome back</h1><p class="lead">${plural(a.sessions, 'session')} · ${plural(a.runs, 'run')}</p></div>
    <div class="bot">${a.stuck ? '<button class="btn primary wide" data-act="tryAgain">Try again</button>' : `<div class="load" role="progressbar" aria-label="Loading"><i style="width:${Math.min(100, Math.round(a.got / a.total * 100))}%"></i></div>`}</div></div>`;
};
routes.arrive.solo = () => true;
routes.choose = function choose() {
  const side = (which, name, d) => {
    const ses = d.sessions.filter(s => s.status === 'done'), last = [...ses.map(s => s.start), ...d.runs.map(r => r.date)].sort().pop();
    return `<button class="card pickone" data-act="keepOne" data-which="${which}"><b>${name}</b><span>${plural(ses.length, 'session')} · ${plural(d.runs.length, 'run')}</span>${last ? `<span>Last ${fmtDate(last)}</span>` : ''}</button>`;
  };
  return `<header class="top tab"><h1>Keep which one?</h1></header>${side('account', 'Your account', ui.choose.account)}${side('phone', 'This phone', S)}`;
};
routes.choose.solo = () => true;
// The state on top of More, updated in place so nothing else on the page moves.
function paintSaved() { const el = document.getElementById('saved'); if (el) el.outerHTML = savedHtml(); }
function savedHtml() {
  const n = saved.waiting, due = backupDue();
  return `<section class="bk ${due || saved.full ? 'due' : ''}" id="saved"><p class="big">${saved.full ? 'Account is full' : n ? `${n} waiting` : 'Everything is saved'}</p>
    <p class="nums"><b>${doneSessions().length}</b> sessions · <b>${S.runs.length}</b> runs · <b>${S.exercises.length}</b> exercises</p></section>`;
}

if (CLOUD) window.addEventListener('pageshow', ev => { if (ev.persisted && current) refreshLogin(); });

const PEOPLE_ERRORS = { email: 'That does not look like an email address.', full: 'The list is full (50 people).', owner: 'You cannot remove yourself.', offline: 'No internet. Try again when you\'re online.', 'signed out': 'Your login has ended. Sign in again in More.', 'only the owner': 'Only the owner can do this.' };
const peopleError = e => (Object.hasOwn(PEOPLE_ERRORS, e) && PEOPLE_ERRORS[e]) || 'That did not work. Please try again.';
routes.people = function peoplePage() {
  if (!acct?.owner) return headSub('People', '#/more', 'Only the owner can open this page.');
  const p = ui.people;
  const used = t => { const n = daysBetween(isoDate(new Date(t)), today()); return n <= 0 ? 'Today' : n === 1 ? 'Yesterday' : `${n} days ago`; };
  const status = x => (!x.joined ? 'Not signed in yet' : [x.owner && 'You', x.seen && used(x.seen), `${plural(x.sessions || 0, 'session')}, ${plural(x.runs || 0, 'run')} this month`].filter(Boolean).join(' · '));
  return `${headSub('People', '#/more')}
  <section class="card form"><label for="inviteEmail">Email of their Google account</label><input id="inviteEmail" type="email" inputmode="email" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="name@gmail.com">
  <div class="actions"><button class="btn primary" data-act="invite">Add</button><button class="btn" data-act="sendLink">Send the link</button></div></section>
  ${p?.error ? `<p class="muted">${peopleError(p.error)}</p>` : !p ? '<p class="muted">Loading…</p>' : `<div class="list">${p.people.map(x => `<div class="row"><div><b class="mail">${esc(x.email).replace('@', '<wbr>@')}</b><span class="small">${status(x)}</span></div>${x.owner ? '' : `<button class="icon bare" data-act="uninvite" data-email="${esc(x.email)}" aria-label="Remove ${esc(x.email)}">${XX}</button>`}</div>`).join('')}</div>`}`;
};
routes.people.tab = 'more';
routes.people.after = async () => {
  if (!acct?.owner || ui.people) return;
  ui.people = await people(today().slice(0, 7));
  redrawPeople();
};
// Redraws the list without losing an address that is being typed.
function redrawPeople() {
  if (current?.fn !== routes.people) return;
  const typed = document.getElementById('inviteEmail')?.value || '';
  rerender();
  const el = document.getElementById('inviteEmail'); if (el) el.value = typed;
}
const accountHtml = row => (!CLOUD ? '' : `<h2>Account</h2>
  <div class="list">
    <div class="row ico2"><span class="ic grey">${icon('user', 21, 1.8)}</span><span class="t">${acctEnded ? 'Login ended' : 'Signed in'}</span><span class="v">${esc(acct.email)}</span></div>
    ${acct.owner ? row('users', 'grey', 'People', '', 'href="#/people"') : ''}
    ${row('shield', 'grey', 'Privacy', '', 'href="#/privacy"')}
    ${acctEnded ? row('out', '', 'Sign in again', '', 'data-act="signIn"', 'button') : row('out', 'grey', 'Sign out', '', 'data-act="signOut"', 'button')}
  </div>`);

// ---------- HOME ----------
const dayCardio = iso => [...S.runs, ...S.activities].filter(x => x.date.slice(0, 10) === iso).reduce((a, x) => a + (x.durSec || 0) / 60, 0);
const setsIn = ses => ses.reduce((a, s) => a + s.entries.reduce((b, e) => b + (isLift(exById(e.exId)) ? workingSets(e, exById(e.exId)).length : 0), 0), 0);
// After Finish, Home counts up from the week's sets before that session, once. Kept on the phone until Home has shown it,
// because Android may close the app between Finish and Home. Only a nicety: without storage Home shows the plain number.
const ROLL = 'lrj-roll';
function saveRoll(wk, from) { try { localStorage.setItem(ROLL, JSON.stringify({ wk, from })); } catch (e) { /* no storage */ } }
function takeRoll(wk, now) {
  try {
    const r = JSON.parse(localStorage.getItem(ROLL)); localStorage.removeItem(ROLL);
    return r && r.wk === wk && r.from >= 0 && r.from < now ? r.from : null;
  } catch (e) { return null; }
}
routes[''] = function home() {
  const act = activeSession();
  const wk = weekKey(nowIso());
  const wkSess = doneSessions().filter(s => weekKey(s.start) === wk);
  const wkSets = setsIn(wkSess);
  const km = S.runs.filter(r => weekKey(r.date) === wk).reduce((a, r) => a + (r.distKm || 0), 0);
  // Monday → Sunday: plates up = working sets that day, blue down = minutes of cardio.
  const mon = parseLocal(wk), todayIso = today();
  const days = [...'MTWTFSS'].map((letter, i) => {
    const d = new Date(mon); d.setDate(mon.getDate() + i);
    const iso = isoDate(d);
    return { iso, letter, sets: setsIn(wkSess.filter(s => s.start.slice(0, 10) === iso)), min: dayCardio(iso) };
  });
  const maxS = Math.max(12, ...days.map(d => d.sets)), maxM = Math.max(45, ...days.map(d => d.min));
  const sel = days.find(d => d.iso === ui.homeDay);
  const [quote, author] = dailyLine().split(' — ');
  const d = new Date();
  const roll0 = FR ? takeRoll(wk, wkSets) : null;
  return `
  <div class="brandrow">${LOGO}<div><b>Lift Run Journey</b><span>${greeting()} · ${DAYS_FULL[d.getDay()]} ${d.getDate()} ${MON3[d.getMonth()]}</span></div></div>
  <section class="week">
    <span class="hero-n ${roll0 != null ? 'counting' : ''}" aria-label="${wkSets}">${roll0 != null ? odo(roll0, wkSets, .6, true) : wkSets}</span>
    <p class="hero-l">working set${wkSets === 1 ? '' : 's'} this week</p>
    ${plates(days.map(x => ({ u: x.sets / maxS, d: x.min / maxM, label: x.letter, cls: `${x.iso === todayIso ? 'today' : ''} ${sel === x ? 'on' : ''}`, attr: `data-act="homeDay" data-i="${x.iso}" aria-label="${DAY3[parseLocal(x.iso).getDay()]}: ${x.sets} sets, ${Math.round(x.min)} min cardio"` })), { cls: sel ? 'pick' : '' })}
    <div class="weekline">${sel ? `<span><b>${DAYS_FULL[parseLocal(sel.iso).getDay()]}</b></span>${sel.sets ? `<span><i style="background:var(--accent)"></i>${plural(sel.sets, 'set')}</span>` : ''}${sel.min ? `<span><i style="background:var(--run)"></i>${Math.round(sel.min)} min cardio</span>` : ''}${!sel.sets && !sel.min ? `<span>${sel.iso > todayIso ? 'Still ahead' : 'Rest'}</span>` : ''}`
    : `<span><i style="background:var(--accent)"></i><b>${wkSess.length}</b> session${wkSess.length === 1 ? '' : 's'}</span><span><i style="background:var(--run)"></i><b>${fmtKm(km)}</b> km run</span>`}</div>
  </section>
  ${act ? `<a class="resume" href="#/workout/${esc(act.id)}"><div><b>Session in progress</b><span>${act.location ? `${esc(act.location)} · ` : ''}started ${fmtTime(act.start)}</span></div><span class="go">Resume</span></a>` : ''}
  <div class="cta">
    <button class="l" data-act="newPlan"><b>Lift</b><span>Start a session</span></button>
    <button class="r" data-act="goto" data-h="#/run/new"><b>Run</b><span>Log a run</span></button>
  </div>
  <p class="quote">${esc(quote)}${author ? ` <span>${esc(author)}</span>` : ''}</p>
  <h2>Recent <a href="#/history">See all</a></h2>
  ${homeRecent(5)}`;
};
routes[''].tab = '';
const DAYS_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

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
// What a session was about: the one or two muscle groups with the most sets. Each set counts once, for its main muscle.
const TITLE_OF = { lats: 'Back', upperback: 'Back', traps: 'Back', lowback: 'Back', chest: 'Chest', fdelt: 'Shoulders', sdelt: 'Shoulders', rdelt: 'Shoulders', biceps: 'Arms', triceps: 'Arms', forearms: 'Arms', quads: 'Quads', glutes: 'Glutes', hams: 'Hamstrings', adductors: 'Adductors', calves: 'Calves', tibialis: 'Shins', abs: 'Core', obliques: 'Core' };
function sessionTitle(s) {
  if (s.program?.name && !s.program.free) return s.program.name; // the same name the plan showed that day
  const n = {};
  for (const e of s.entries) {
    const ex = exById(e.exId), m = ex?.kind === 'lift' && musclesOf(ex); if (!m) continue;
    const g = TITLE_OF[Object.entries(m).reduce((a, b) => (b[1] > a[1] ? b : a))[0]];
    n[g] = (n[g] || 0) + countedSets(e, ex);
  }
  const top = Object.entries(n).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 2).map(x => x[0]);
  return top.length ? top.join(' & ') : s.entries.every(e => exById(e.exId)?.kind === 'mobility') ? 'Mobility' : 'Lifting';
}
// One row for a session, run, bike ride or swim. Used on Home and in History, so both read the same.
function logRow({ s, r, a }) {
  const iso = s ? s.start : (r || a).date, d = parseLocal(iso), isToday = iso.slice(0, 10) === today();
  const day = `<div class="day"><b>${d.getDate()}</b><span>${isToday ? 'Today' : DAY3[d.getDay()]}</span></div>`;
  const row = (href, cls, title, sub, val, small) => `<a class="rr ${cls}" href="${esc(href)}">${day}<div class="t"><b>${title}</b><span>${esc(sub)}</span></div><div class="val"><b>${esc(val)}</b><span>${esc(small) || '&nbsp;'}</span></div></a>`;
  if (a) return row(`#/run/${a.id}`, 'r', esc(actTitle(a)), [a.location, a.dist && a.durSec ? fmtDur(a.durSec) : ''].filter(Boolean).join(' · '), actDist(a) || fmtDur(a.durSec), actRate(a));
  if (r) return row(`#/run/${r.id}`, 'r', `${r.type === 'Race' && r.raceName ? esc(r.raceName) : `${esc(r.type)} run`}${camMark(r.id)}`, [r.location, fmtDur(r.durSec)].filter(Boolean).join(' · '), `${r.distKm} km`, r.type === 'Race' ? fmtDur(r.durSec) : fmtPace(r.durSec, r.distKm));
  const n = s.entries.length, sets = s.entries.reduce((x, e) => x + e.sets.length, 0);
  const mins = s.end ? Math.round((parseLocal(s.end) - parseLocal(s.start)) / 6e4) : 0;
  return row(`#/session/${s.id}`, '', `${esc(sessionTitle(s))}${camMark(s.id)}`, [s.location, plural(n, 'exercise')].filter(Boolean).join(' · '), plural(sets, 'set'), mins > 0 ? `${mins} min` : '');
}
const logItems = (filter = 'all') => [
  ...(filter !== 'run' ? doneSessions().map(s => ({ d: s.start, s })) : []),
  ...(filter !== 'lift' ? S.runs.map(r => ({ d: r.date, r })) : []),
  ...(filter !== 'lift' ? S.activities.map(a => ({ d: a.date, a })) : []),
].sort((x, y) => (x.d < y.d ? 1 : -1));

// Home "Recent": at most 5 rows (the full list lives in History).
function homeRecent(limit = 5) {
  const items = logItems().slice(0, limit);
  return items.length ? `<div class="rows">${items.map(i => logRow(i)).join('')}</div>` : '<p class="muted">Your first session or run shows up here.</p>';
}
function backupDue() {
  if (CLOUD) return Date.now() - saved.since > 7 * 86400000; // something could not be saved for a week
  if (!doneSessions().length && !S.runs.length && !S.activities.length) return false;
  const lb = S.meta.lastBackup;
  return !lb || daysBetween(lb.slice(0, 10), today()) >= 7;
}

// A segmented control (one choice). Same data-act as chips, so the existing handler applies.
const seg = (name, opts, val) => `<div class="seg">${opts.map(([v, label]) => `<button class="${String(v) === String(val) ? 'on' : ''}" data-act="chip" data-name="${esc(name)}" data-val="${esc(v)}">${esc(label)}</button>`).join('')}</div>`;

// History by month: the totals, one small plate per day, then the rows.
// Three months at a time, so the page stays quick after years of training.
function activityList(filter = 'all') {
  const items = logItems(filter);
  if (!items.length) return '<p class="lead">Nothing logged yet.</p>';
  const groups = [], show = ui.histMonths || 3;
  for (const i of items) {
    const k = i.d.slice(0, 7);
    if (groups.at(-1)?.k !== k) groups.push({ k, items: [] });
    groups.at(-1).items.push(i);
  }
  const thisYear = String(new Date().getFullYear());
  return groups.slice(0, show).map(g => {
    const [y, m] = g.k.split('-'), of = k => g.items.filter(i => i[k]).map(i => i[k]);
    const ses = of('s'), runs = of('r'), acts = of('a'), bikes = acts.filter(a => a.sport === 'bike').length, swims = acts.length - bikes;
    const sum = [ses.length ? `<b>${ses.length}</b> session${ses.length === 1 ? '' : 's'}` : '', runs.length ? `<b>${fmtKm(runs.reduce((a, r) => a + (r.distKm || 0), 0))}</b> km` : '',
      bikes ? `<b>${bikes}</b> bike${bikes === 1 ? '' : 's'}` : '', swims ? `<b>${swims}</b> swim${swims === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
    const days = Array.from({ length: new Date(+y, +m, 0).getDate() }, (_, i) => `${g.k}-${String(i + 1).padStart(2, '0')}`);
    const u = days.map(d => ses.filter(s => s.start.slice(0, 10) === d).reduce((a, s) => a + s.entries.reduce((b, e) => b + e.sets.length, 0), 0));
    const dn = days.map(d => [...runs, ...acts].filter(x => x.date.slice(0, 10) === d).reduce((a, x) => a + (x.durSec || 0) / 60, 0));
    const mu = Math.max(1, ...u), md = Math.max(45, ...dn);
    return `<section class="month"><h2>${MONTHS_FULL[+m - 1]}${y === thisYear ? '' : ` ${y}`}</h2><p class="sum">${sum}</p>${plates(days.map((_, i) => ({ u: u[i] / mu, d: dn[i] / md })))}<div class="rows">${g.items.map(i => logRow(i)).join('')}</div></section>`;
  }).join('') + (groups.length > show ? '<div class="actions"><button class="btn" data-act="histMore">Show earlier</button></div>' : '');
}

// ---------- PLAN ----------
function newDraft() {
  return { location: null, sleep: null, exIds: [] };
}
const saveDraft = () => setMeta('draft', draft);
// The plan being built stays on this phone, but the program can change on another one (or in a restored backup).
// A plan that points to a program day that is not there any more gets today's day instead.
function checkDraft() {
  if (!draft) return;
  if (!Array.isArray(draft.exIds)) { draft = null; saveDraft(); return; }
  const d = draft.program;
  if (!d || d.free) return;
  const g = programNow();
  if (g?.sessions[d.day]) return;
  if (g) fillDraftDay(g, g.today); else delete draft.program;
  saveDraft();
}

routes.plan = function plan() {
  checkDraft();
  if (!draft) draft = newDraft();
  const ctx = planCtx();
  const learned = learnFactors(recSessions(), S.exercises);
  const lastSame = draft.location ? doneSessions().filter(s => s.location === draft.location).sort((a, b) => (a.start < b.start ? 1 : -1))[0] : null;
  const skipped = draft.program && !draft.program.free ? skippedNow() : [];
  const list = draft.exIds.map((id, i) => {
    const ex = exById(id);
    if (!ex) return '';
    const rec = recommend(ex, { ...ctx, position: i }, { sessions: recSessions(), runs: S.runs, activities: S.activities, learned });
    const why = ui.openWhy['p' + id], t = targetParts(rec, ex), isRec = rec.kind === 'rec';
    const open = ui.planOpen === id, skip = skipped.includes(ex.name);
    return `<div class="ex2" data-act="planOpen" data-id="${esc(id)}">
      <div class="h"><button class="exname" data-act="planOpen" data-id="${esc(id)}" aria-expanded="${open}">${esc(ex.name)}</button><span class="kg">${t.kg}</span></div>
      <div class="m"><span>${isRec ? t.reps : rec.kind === 'last' ? lastText(rec.last, ex) : firstTime(ex)}</span>${isRec ? `<button class="link" data-act="why" data-k="p${esc(id)}">${why ? 'Hide' : 'Why?'}</button>` : ''}</div>${skip ? skipLine(ex.name, open) : ''}
      ${isRec && why ? `<ul class="why">${rec.reasons.map(r => `<li>${esc(r)}</li>`).join('')}<li class="muted">${lastText({ date: rec.base.date, location: rec.base.location, sets: rec.base.sets }, ex)}</li></ul>` : ''}
      ${open ? exTools({ mv: 'mv', swap: 'swapPlan', rm: 'rmPlan' }, i, draft.exIds.length) : ''}
    </div>`;
  }).join('');
  const ready = draft.location && draft.exIds.length;
  return `
  <header class="top sub"><button class="back" data-act="back" data-h="#/" aria-label="Back">${BACK}</button>${planProgramHtml()}</header>
  <section class="checkin">
    <div><p class="lbl">Where are you training?</p>${even('location', LOCS.map(l => [l, l]), draft.location)}</div>
    <div><p class="lbl">Sleep last night, hours</p>${even('sleep', SLEEP, draft.sleep)}</div>
  </section>
  <h2>Exercises</h2>
  ${list || '<p class="muted">Add what you plan to do today, in order.</p>'}
  <div class="actions">
    <button class="btn" data-act="openPicker" data-mode="plan">Add exercise</button>
    ${lastSame && !draft.exIds.length ? `<button class="btn ghost" data-act="copyLast" data-id="${esc(lastSame.id)}">Copy last ${draft.location} session</button>` : ''}
  </div>
  <div class="sticky"><button class="btn primary wide" data-act="startSession" ${ready ? '' : 'disabled'}>${!draft.location ? 'Pick a location to start' : draft.exIds.length ? 'Start session' : 'Add an exercise to start'}</button></div>
  ${pickerHtml()}${daySheetHtml()}${swapHtml()}`;
};
routes.plan.solo = () => true;

// Up, Down, Replace and Remove: the same four buttons on the program page, on Plan and during a session.
const exTools = (act, i, n, extra = '') => `<div class="tools four"><button class="btn" data-act="${act.mv}" data-i="${i}" data-d="-1" ${extra} ${i === 0 ? 'disabled' : ''}>${UP}Up</button><button class="btn" data-act="${act.mv}" data-i="${i}" data-d="1" ${extra} ${i === n - 1 ? 'disabled' : ''}>${DOWN}Down</button><button class="btn" data-act="${act.swap}" data-i="${i}" ${extra}>Replace</button><button class="btn danger" data-act="${act.rm}" data-i="${i}" ${extra}>Remove</button></div>`;
// Left out twice in a row: one quiet line, with Replace next to it (not when the four buttons are open: they have it).
const skipLine = (name, open) => `<div class="skip"><span>Skipped last 2 times</span>${open ? '' : `<button class="link" data-act="swapSkipped" data-n="${esc(name)}">Replace</button>`}</div>`;

// The sheet with what can take the place of an exercise. ui.swap: { ex: id, scope: 'program' | 'plan' | 'session', i }
function swapHtml() {
  if (!ui.swap) return '';
  const ex = exById(ui.swap.ex), g = programNow();
  if (!ex) return '';
  const { scope } = ui.swap;
  if (scope === 'program' && !g) return '';
  const sess = scope === 'session' ? S.sessions.find(s => s.id === current.args[0]) : null;
  const days = scope === 'program' ? g.sessions.filter(d => d.items.some(x => x.n === ex.name)) : [];
  const taken = scope === 'program' ? days.flatMap(d => d.items.map(x => x.n)) : (sess ? sess.entries.map(e => e.exId) : draft.exIds).map(id => exById(id)?.name);
  const m = g?.sessions.flatMap(d => d.items).find(x => x.n === ex.name)?.m || null, times = {};
  doneSessions().forEach(s => s.entries.forEach(e => { times[e.exId] = (times[e.exId] || 0) + 1; }));
  const list = optionsFor(ex, S.exercises, { answers: g?.p.answers, m, taken }).sort((a, b) => (times[b.id] || 0) - (times[a.id] || 0) || a.name.localeCompare(b.name));
  return `<div class="modal" data-act="closeSwap"><div class="sheet day" data-act="noop"><div class="sheethead"><b class="grow">Replace ${esc(ex.name)}</b><button class="btn small" data-act="closeSwap">Cancel</button></div>
    <div class="sheetbody">${list.map(e => `<button class="pick" data-act="swapPick" data-id="${esc(e.id)}"><span>${esc(e.name)}</span><span class="muted small">${times[e.id] ? `Done ${times[e.id] === 1 ? 'once' : `${times[e.id]} times`}` : ''}</span></button>`).join('') || '<p class="muted">No other exercise for this muscle with your equipment.</p>'}</div></div></div>`;
}

// A target in two parts: the weight (read first) and the reps.
// An exercise that was never logged: how to choose the first weight, in the exercise's own rep range.
function firstTime(ex) {
  if (ex.kind === 'mobility' || ex.format === 'hold' || ex.format === 'dist' || isCarry(ex)) return 'First time: just log what you do.';
  const lo = ex.repMin || 8, hi = ex.repMax || 12, reps = lo === hi ? lo : `${lo}–${hi}`;
  return ex.format === 'wr' ? `First time: pick a weight you can lift ${reps} times.` : `First time: aim for ${reps} clean reps.`;
}

function targetParts(rec, ex) {
  if (!rec || rec.kind !== 'rec') return { kg: '', reps: '' };
  const per = rec.repsBySet || [], side = sides(ex) ? ' each side' : '';
  return {
    kg: rec.weight != null && ex.format === 'wr' ? `${fmtKg(rec.weight)} <small>${unitW(ex)}</small>` : '',
    reps: (per.length > 1 && new Set(per).size > 1 ? `${per.join(', ')} reps` : `${rec.sets} × ${rec.reps} reps`) + side,
  };
}

function planCtx() {
  return { location: draft.location || 'Home', sleep: draft.sleep != null ? +draft.sleep : null, start: nowIso() };
}

// ---------- exercise picker (modal) ----------
const muscleLabel = ex => { const m = mainMuscles(ex)[0]; return m ? MUSCLE_NAMES[m] : ex.group.charAt(0).toUpperCase() + ex.group.slice(1); };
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
  const item = (e, why = '') => `<button class="pick ${selected.has(e.id) ? 'on' : ''}" data-act="pick" data-id="${esc(e.id)}"><span>${esc(e.name)}</span><span class="muted small">${why ? esc(why) : prog ? `${counts[e.id] || 0} sessions` : lastUsed[e.id] ? fmtShort(lastUsed[e.id]) : esc(muscleLabel(e))}</span></button>`;
  const dym = suggestions.length ? `<h3 class="dym">Did you mean</h3>${suggestions.map(x => item(x.ex, x.why)).join('')}` : '';
  const block = (title, arr, cls = '') => (arr.length ? `<h3 class="${cls}">${title}</h3>${arr.map(e => item(e)).join('')}` : '');
  return `<div class="modal" data-act="closePicker"><div class="sheet" data-act="noop">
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
const heaviestText = (e, ex) => { const t = heaviestSet(e, ex); return t ? `${fmtKg(t.w)} ${unitW(ex)} × ${t.text}` : ''; };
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
    if (isCarry(ex)) return b.w ? { x: parseLocal(s.start), y: b.w, label: `<b>${esc(heaviestText(e, ex))}</b> · ${fmtShort(s.start)} · ${esc(s.location || '')}` } : null;
    const y = ex.format === 'wr' && b.w ? +e1rm(b.w, b.r).toFixed(1) : b.r;
    return { x: parseLocal(s.start), y, label: `<b>${fmtKg(+y.toFixed(1))} ${ex.format === 'wr' ? unitW(ex) : ''}</b> · ${fmtShort(s.start)} · ${esc(s.location || '')}` };
  }).filter(Boolean);
  const list = rows.map(({ s, e }) => {
    const b = isLift(ex) ? entryBest(e, ex) : null;
    const est = b && ex.format === 'wr' && b.w ? `<span class="muted small">est. 1RM ${fmtKg(+e1rm(b.w, b.r).toFixed(1))}</span>` : '';
    const rir = [...e.sets].reverse().find(x => x.rir != null);
    return `<div class="hrow"><div class="hhead"><b>${fmtDate(s.start)}</b>${locBadge(s.location)}</div>
      <div class="small">${e.sets.map(x => fmtSet(x, ex)).join(' · ')}</div>
      <div class="hmeta">${est}${rir ? `<span class="muted small">${rir.rir === 3 ? '3+' : esc(rir.rir)} left</span>` : ''}</div></div>`;
  }).join('');
  const tab = ui.histTab === 'history' ? 'history' : 'records';
  const seg = `<div class="seg">${[['records', 'Records'], ['history', 'History']].map(([k, l]) => `<button class="${tab === k ? 'on' : ''}" data-act="histTab" data-k="${k}">${l}</button>`).join('')}</div>`;
  const head = `<div class="modal" data-act="closeHist"><div class="sheet hist" data-act="noop">
    <div class="sheethead"><b class="grow">${esc(ex.name)}</b><button class="btn small" data-act="closeHist">Close</button></div>
    <div class="sheetbody">${seg}`;
  if (tab === 'records') return `${head}${recordsHtml(ex)}</div></div></div>`;
  return `${head}
      ${pts.length > 1 ? lineChart([{ name: ex.name, color: 'var(--accent)', points: pts }], { yLabel: isCarry(ex) ? 'heaviest weight' : ex.format === 'wr' ? 'est. 1RM' : 'best reps', height: 160, hint: isCarry(ex) ? 'Heaviest weight' : ex.format === 'wr' ? 'Estimated 1RM' : 'Best reps' }) : ''}
      <h3>Last ${rows.length} session${rows.length === 1 ? '' : 's'}</h3>
      ${list || '<p class="muted">No history yet.</p>'}
      <button class="btn ghost wide" data-act="histToProgress" data-id="${esc(ex.id)}">Full chart in Progress</button>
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
  if (isCarry(ex)) {
    const top = (k, l, val) => { const b = best(sets.filter(st => st[k] > 0), st => st[k]); return b ? { label: l, value: val(b), date: b.date } : null; };
    return { type: 'carry', sides: [''], rows: [top('w', 'Heaviest', b => `${fmtKg(b.w)} ${unitW(ex)}`), top('m', 'Farthest', b => `${b.m} m`), top('sec', 'Longest', b => fmtDur(b.sec))].filter(Boolean) };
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
      <table class="rec ${two ? '' : 'one'}"><thead><tr><th>Reps</th>${two ? '<th>Right</th><th>Left</th>' : '<th>Best</th>'}</tr></thead>
      <tbody>${rec.rows.map(r => `<tr><td class="r">${r.reps}</td>${r.cells.map(c => cell(c, kg)).join('')}</tr>`).join('')}</tbody></table>`;
  }
  if (rec.type === 'carry') return rec.rows.length ? `<table class="rec one"><tbody>${rec.rows.map(r => `<tr><td class="r">${r.label}</td>${cell(r, esc)}</tr>`).join('')}</tbody></table>` : '<p class="muted">No sets yet.</p>';
  if (!rec.cells.some(Boolean)) return '<p class="muted">No sets yet.</p>';
  const label = { reps: 'Most reps in one set', hold: 'Longest hold', dist: 'Farthest' }[rec.type];
  const unit = { reps: v => `${v} reps`, hold: v => fmtDur(v), dist: v => `${v} m` }[rec.type];
  return `<p class="hint">${label}${two ? ', per side' : ''}.</p>
    <table class="rec ${two ? '' : 'one'}"><thead><tr>${two ? '<th>Right</th><th>Left</th>' : '<th>Best</th>'}</tr></thead>
    <tbody><tr>${rec.cells.map(c => cell(c, unit)).join('')}</tr></tbody></table>`;
}

// ---------- WORKOUT (active or editing) ----------
routes.workout = function workout(id) {
  const s = S.sessions.find(x => x.id === id);
  if (!s) return `<p>Session not found.</p>`;
  const editing = s.status === 'done';
  const p = sessionPlates(s, ui.newPlate ?? null); ui.newPlate = null;
  const open = openSet(s);
  const all = p.total > 0 && p.done === p.total;
  const act = editing ? 'saveEdit' : 'finish', word = editing ? 'Save' : 'Finish';
  const rows = s.entries.map((e, ei) => (open.has(e) ? entryCard(s, e, ei) : entryRow(s, e, ei))).join('');
  ui.folded = null; // the fold plays once
  return `
  <header class="shead"><button class="back" data-act="back" data-h="#/" aria-label="Back">${BACK}</button>
    <div class="mid">${barbell(p.list)}<span>${editing ? 'Edit session' : `<b>${p.done}</b> of ${p.total} sets`}</span></div>
    <button class="btn ${all || editing ? 'primary' : ''}" data-act="${act}" data-id="${esc(s.id)}">${word}</button></header>
  <p class="ctx">${esc([s.location, fmtTime(s.start), s.sleep != null ? `sleep ${sleepTxt(s.sleep)} h` : '', editing ? fmtDate(s.start) : ''].filter(Boolean).join(' · '))}</p>
  ${rows}
  <div class="actions"><button class="btn" data-act="openPicker" data-mode="session" data-id="${esc(s.id)}">Add exercise</button></div>
  <div class="sessactions">${editing ? '' : `<button class="btn primary wide" data-act="finish" data-id="${esc(s.id)}">Finish session</button><button class="dellink" data-act="discard" data-id="${esc(s.id)}">Discard session</button>`}</div>
  ${pickerHtml()}${histHtml()}${swapHtml()}`;
};

// Which exercises are open. Starts with the first unfinished one; the next opens when an exercise is complete.
// A finished one folds to a single row at the first set of another exercise, unless you opened it yourself (see tickSet).
const entryDone = e => e.sets.length > 0 && e.sets.every(x => x.doneAt);
function openSet(s) {
  if (ui.sOpen?.id !== s.id) {
    const first = s.entries.find(e => !entryDone(e)) || s.entries[0];
    ui.sOpen = { id: s.id, set: new Set(first ? [first] : []), pin: new Set() };
  }
  return ui.sOpen.set;
}
function entryRow(s, e, ei) {
  const ex = exById(e.exId);
  if (!ex) return '';
  const done = e.sets.filter(x => x.doneAt || s.status === 'done'), pbs = livePbs(s, e, ex), full = done.length === e.sets.length && done.length > 0;
  const t = targetParts(e.target, ex);
  const sub = done.length ? `<span class="sl">${done.map(x => `<span>${fmtSet(x, ex)}</span>`).join('')}</span>` : [t.kg, t.reps].filter(Boolean).join(' · ') || plural(e.sets.length, 'set');
  return `<button class="exrow ${full ? 'dn' : ''} ${ui.folded?.has(e) ? 'folded' : ''}" data-act="exOpen" data-e="${ei}"><div><b>${esc(ex.name)}</b><span class="s">${sub}</span></div><div class="rt">${Object.keys(pbs).length ? '<em>New best</em>' : ''}${full ? `<span class="tk" role="img" aria-label="${done.length} of ${e.sets.length} sets done">${icon('check', 20, 2.8)}</span>` : done.length ? `<span class="part">${done.length} of ${e.sets.length}</span>` : ''}</div></button>`;
}

// Rest is chosen per exercise (1:00 / 1:30 / 2:00 / 3:00 / Custom), 2:00 when not changed, and remembered per exercise.
// It is not measured from the ✓ taps: that included the set itself and late taps, so it was not accurate.
const DEFAULT_REST = 120;
const REST_CHOICES = [60, 90, 120, 180];
function restRow(e, ei, ex) {
  const rest = e.rest ?? DEFAULT_REST, open = ui.restOpen === ei;
  const preset = REST_CHOICES.includes(rest);
  const opts = [...REST_CHOICES.map(v => [v, fmtDur(v)]), ['custom', preset ? 'Custom' : fmtDur(rest)]];
  const custom = ui.restCustom === ei ? `<input class="restin" inputmode="numeric" data-e="${ei}" data-f="rest" placeholder="230 = 2:30" value="${preset ? '' : fmtDur(rest)}">` : '';
  return `<button class="quiet" data-act="restOpen" data-e="${ei}"><span>Rest between sets</span><b>${fmtDur(rest)}${CHEV}</b></button>${open ? `<div class="restopen">${even(`rest:${ei}`, opts, preset ? rest : 'custom')}${custom}</div>` : ''}`;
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
  if (isCarry(ex)) delete d[carryBy(e, ex) === 'm' ? 'sec' : 'm']; // only the one that is asked for
  return d;
}
// A carry is logged in metres or in time: what was chosen for this entry, else what its sets hold, else the last choice.
const carryBy = (e, ex) => e.by || (e.sets.some(x => x.m > 0) ? 'm' : e.sets.some(x => x.sec > 0) ? 'sec' : ex.by || 'm');
// Typed time of a carry: "40" = 40 s, "130" or "1:30" = 1 min 30.
const parseCarry = v => (/^\d{1,2}$/.test(v.trim()) ? +v.trim() || null : parseDur(v));

function entryCard(s, e, ei) {
  const ex = exById(e.exId);
  if (!ex) return '';
  const t = e.target, tp = targetParts(t, ex);
  const why = ui.openWhy['w' + ei], more = ui.exMore === e;
  const head = `<div class="h">${exName(ex)}<button class="ib ${more ? 'on' : ''}" data-act="exMore" data-e="${ei}" aria-label="Options"><svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg></button><button class="ib" data-act="exOpen" data-e="${ei}" aria-label="Fold">${icon('x', 20, 2).replace(ICONS.x, 'M6 15l6-6 6 6')}</button></div>`;
  const tline = t && t.kind === 'rec'
    ? `<p class="tg">${tp.kg ? `<b>${tp.kg}</b> · ` : ''}${tp.reps}<button class="link" data-act="why" data-k="w${ei}">${why ? 'Hide' : 'Why?'}</button></p>${why ? `<ul class="why">${t.reasons.map(r => `<li>${esc(r)}</li>`).join('')}</ul>` : ''}`
    : t && t.kind === 'last' ? `<p class="tg muted">${lastText(t.last, ex)}</p>` : !t ? `<p class="tg muted">${firstTime(ex)}</p>` : '';
  const tools = more ? exTools({ mv: 'emv', swap: 'swapEntry', rm: 'erm' }, ei, s.entries.length) : '';
  const by = isCarry(ex) ? carryBy(e, ex) : null;
  const cols = ex.format === 'hold' ? (sides(ex) ? ['R sec', 'L sec'] : ['sec'])
    : ex.format === 'dist' ? ['m']
    : by ? [unitW(ex), by === 'm' ? 'm' : 'min']
    : [...(ex.format === 'wr' ? [unitW(ex)] : []), ...(sides(ex) ? ['R reps', 'L reps'] : ['reps'])];
  const fields = ex.format === 'hold' ? (sides(ex) ? ['secR', 'secL'] : ['sec'])
    : ex.format === 'dist' ? ['m']
    : by ? ['w', by]
    : [...(ex.format === 'wr' ? ['w'] : []), ...(sides(ex) ? ['rR', 'rL'] : ['r'])];
  const pbs = livePbs(s, e, ex);
  const rows = e.sets.map((st, si) => {
    const d = setDefaults(s, e, si);
    const show = (f, v) => (by && f === 'sec' && v != null ? fmtDur(v) : v);
    // A carry set that was logged in the other unit keeps showing what was logged.
    const other = by === 'm' ? 'sec' : 'm', was = by && st[by] == null && st[other] > 0;
    const inputs = fields.map(f => was && f === by ? `<input inputmode="decimal" data-e="${ei}" data-s="${si}" data-f="${other}" value="${esc(carryText(st))}">` : `<input inputmode="decimal" data-e="${ei}" data-s="${si}" data-f="${f}" value="${esc(show(f, st[f]))}" placeholder="${esc(show(f, d[f]))}">`).join('');
    const dropFields = sides(ex) ? [['w', 'kg'], ['rR', 'R reps'], ['rL', 'L reps']] : [['w', 'kg'], ['r', 'reps']];
    const drops = (st.drop || []).map((dp, di) => `<div class="setrow drop dcols${dropFields.length}"><span class="sn">↳</span>${dropFields.map(([f, ph]) => `<input inputmode="decimal" data-e="${ei}" data-s="${si}" data-d="${di}" data-f="${f}" value="${esc(dp[f])}" placeholder="${ph}">`).join('')}<button class="icon" data-act="rmDrop" data-e="${ei}" data-s="${si}" data-d="${di}" aria-label="Remove drop">${XX}</button></div>`).join('');
    const key = `${ei}:${si}`;
    const meta = more ? `<div class="setmeta">${ex.format === 'wr' ? `<button class="link" data-act="addDrop" data-e="${ei}" data-s="${si}">Add drop</button>` : ''}<button class="link rm" data-act="rmSet" data-e="${ei}" data-s="${si}">Remove set</button></div>` : '';
    return `<div class="setrow cols${fields.length} ${st.doneAt ? 'ok' : ''}"><span class="sn">${si + 1}</span>${inputs}<button class="done ${st.doneAt ? 'on' : ''} ${ui.justDone === key ? 'pop' : ''}" data-act="done" data-e="${ei}" data-s="${si}" aria-label="Set done">${icon('check', 24, 2.6)}</button></div>
      ${pbs[si] ? bestHtml(pbs[si], ex, ui.pbShow === key, ui.justDone === key) : ''}${drops}${meta}`;
  }).join('');
  ui.justDone = ui.justDone?.startsWith(`${ei}:`) ? null : ui.justDone;
  const lastDone = [...e.sets].reverse().find(x => x.doneAt);
  const dropAt = lastDone ? e.sets.indexOf(lastDone) : 0;
  const rir = isLift(ex) && !by && lastDone ? `<div class="rir"><p class="lbl">Reps left in the tank, last set</p>${even(`rir:${ei}`, [[0, '0'], [1, '1'], [2, '2'], [3, '3+']], lastDone.rir)}</div>` : '';
  return `<section class="exopen">${head}${tline}${tools}${by ? seg(`carry:${ei}`, [['m', 'Distance'], ['sec', 'Time']], by) : ''}
    <div class="sethead cols${fields.length}"><span></span>${cols.map(c => `<span>${c}</span>`).join('')}<span></span></div>
    ${rows}
    <div class="addrow"><button class="btn" data-act="addSet" data-e="${ei}">Add set</button>${ex.format === 'wr' && e.sets.length ? `<button class="btn" data-act="addDrop" data-e="${ei}" data-s="${dropAt}">Add drop</button>` : ''}</div>
    ${rir}
    ${restRow(e, ei, ex)}
    <textarea data-e="${ei}" data-f="note" placeholder="Note" rows="1">${esc(e.note || '')}</textarea>
  </section>`;
}

// A personal best, right where it happened. The latest one is shown large; earlier ones leave a quiet line.
// The number rolls from the old record to the new one once, when the set is ticked.
// What a record is counted in besides the weight: reps, or metres or time for a carry.
const amount = (n, unit) => (unit === 'm' ? `${+n.toFixed(1)} m` : unit === 'sec' ? fmtDur(n) : plural(n, 'rep'));
function bestHtml(b, ex, big, go) {
  const heavier = b.w > b.pw, side = sides(ex) ? ' each side' : '';
  const gain = heavier ? `+${fmtKg(+(b.w - b.pw).toFixed(2))} kg` : `+${amount(b.r - b.pr, b.unit)}`;
  if (!big) return `<p class="bestq"><b>New best</b> ${gain}</p>`;
  const time = !heavier && b.unit === 'sec'; // a time does not roll
  const [from, to] = heavier ? [b.pw, fmtKg(b.w)] : [b.pr, time ? fmtDur(b.r) : String(b.r)];
  const unit = heavier ? `${unitW(ex)} × ${b.unit ? amount(b.r, b.unit) : b.r}${side}` : `${b.unit ? (b.unit === 'm' ? 'm' : '') : 'reps'}${side}${b.w ? ` at ${fmtKg(b.w)} ${unitW(ex)}` : ''}`;
  const was = heavier ? `${fmtKg(b.pw)} ${unitW(ex)}` : b.unit ? amount(b.pr, b.unit) : `${b.pr} reps`;
  return `<div class="best ${go ? 'go' : ''}" role="status"><div><div class="k ${go ? 'shine go' : ''}">New best</div><div class="v" aria-label="${to}">${go && !time ? odo(from, to, .45) : to}<small>${unit}</small></div><div class="w">Was ${was}${b.date ? `, ${fmtShort(b.date)}` : ', earlier today'}</div></div>
    <div><svg viewBox="0 0 78 44" aria-hidden="true"><g fill="var(--accent-lt)"><rect x="14" y="19" width="50" height="6" rx="3"/><rect class="pl1" x="16" y="2" width="9" height="40" rx="3.5"/><rect class="pr1" x="53" y="2" width="9" height="40" rx="3.5"/><rect class="pl2" x="5" y="9" width="8" height="26" rx="3"/><rect class="pr2" x="65" y="9" width="8" height="26" rx="3"/></g></svg><div class="g">${gain}</div></div></div>`;
}

// ---------- SESSION DETAIL ----------
routes.session = function session(id) {
  const s = S.sessions.find(x => x.id === id);
  if (!s) return `<p>Session not found.</p>`;
  const dur = s.end ? (parseLocal(s.end) - parseLocal(s.start)) / 1000 : null;
  const just = ui.justFinished === s.id;
  const body = s.entries.map(e => {
    const ex = exById(e.exId);
    if (!ex) return '';
    const t = e.target, pbs = livePbs(s, { ...e, sets: e.sets.map(x => ({ ...x, doneAt: 1 })) }, ex);
    let hit = '';
    if (t && t.kind === 'rec' && isLift(ex)) {
      const h = targetHits(e, ex); // one rule for the session page, the line after Finish and PB logic
      hit = `<span class="hit ${h.hit >= t.sets ? 'good' : ''}">${h.hit} of ${t.sets} on target</span>`;
    }
    const f = [t && t.kind === 'rec' && isLift(ex) ? `Target ${fmtTarget(t, ex)}` : '', e.rest != null ? `Rest ${fmtDur(e.rest)}` : ''].filter(Boolean).join(' · ');
    return `<div class="sx"><div class="h">${exName(ex)}${hit}</div>
      <ol>${e.sets.map((x, i) => `<li class="${pbs[i] ? 'pb' : ''}">${fmtSet(x, ex)}${x.rir != null ? ` <span class="muted small">${x.rir === 3 ? '3+' : esc(x.rir)} left</span>` : ''}${x.rpe != null ? ` <span class="muted small">RPE ${esc(x.rpe)}</span>` : ''}</li>`).join('')}</ol>
      ${f ? `<div class="f">${f}</div>` : ''}${e.note ? `<p class="note">${esc(e.note)}</p>` : ''}</div>`;
  }).join('');
  const sub = [fmtTime(s.start), !just && dur >= 60 ? `${Math.round(dur / 60)} min` : '', s.sleep != null ? `sleep ${sleepTxt(s.sleep)} h` : '', s.source === 'hevy' ? 'imported from Hevy' : ''].filter(Boolean).map(esc).join(' · ');
  return `
  ${just ? `<header class="top x"><button class="back" data-act="back" data-h="#/history" aria-label="Close">${icon('x', 24, 2)}</button></header>${ackHtml(s, dur)}`
    : `${headSub(fmtDate(s.start).replace(/ \d{4}$/, y => (y.trim() === String(new Date().getFullYear()) ? '' : y)), '#/history', sub)}<div class="sbar">${barbell(sessionPlates(s).list, 'md')}</div>${pbList(s)}`}
  ${musclesCard([s], 'Muscles worked', [1, 2, 3], 'sets this session')}
  ${just ? `${photoBlock(s.id)}<div class="actions"><button class="btn ghost" data-act="seeSession">See session</button></div><div class="sticky"><button class="btn primary wide" data-act="runDone">Done</button></div>${photoViewer()}` : `
  <h2>Sets</h2>
  ${body}
  ${photoBlock(s.id)}
  <div class="checkin"><div><p class="lbl">Location</p>${even(`sloc:${s.id}`, LOCS.map(l => [l, l]), s.location)}</div></div>
  <div class="sessactions"><button class="btn wide" data-act="goto" data-h="#/workout/${esc(s.id)}">Edit sets</button><button class="dellink" data-act="delSession" data-id="${esc(s.id)}">Delete session</button></div>
  ${histHtml()}${photoViewer()}`}`;
};
routes.session.solo = id => ui.justFinished === id;

// ---------- optional photo (one per session or run; a small extra, never the main thing) ----------
const CAM = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>';
const photoOf = id => S.photos.find(p => p.id === id);
const camMark = id => (photoOf(id) ? `<span class="cammark" title="Photo">${CAM}</span>` : '');
// Two ways in: the camera opens at once (capture), or the phone's own photo picker.
const photoInput = (id, cam) => `<input type="file" accept="image/*" ${cam ? 'capture="environment"' : ''} data-photo-for="${esc(id)}" hidden>`;
const GALLERY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16v14H4zM4 16l5-5 4 4 2.500-2.500L20 17"/><circle cx="15.500" cy="9" r="1.300"/></svg>';
const photoButtons = (id, cls) => `<label class="${cls}">${CAM}<span>Take photo</span>${photoInput(id, true)}</label><label class="${cls}">${GALLERY}<span>Gallery</span>${photoInput(id)}</label>`;
function photoBlock(id) {
  const p = photoOf(id);
  return p ? `<div class="moment"><button class="momentimg" data-act="viewPhoto" data-id="${esc(id)}" aria-label="Open photo"><img src="${esc(p.data)}" alt=""></button></div>`
    : `<div class="momentadd">${photoButtons(id, 'momentbtn')}</div>`;
}
function photoViewer() {
  const id = ui.photoView, p = id && photoOf(id);
  if (!p) return '';
  return `<div class="viewer"><button class="x" data-act="closePhoto" aria-label="Close">×</button><img src="${esc(p.data)}" alt="">
    <div class="va">${photoButtons(id, 'btn')}<button class="btn danger" data-act="removePhoto" data-id="${esc(id)}">Remove</button></div></div>`;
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
const verdictOf = s => (s.program?.deload ? { kind: 'good', title: 'Deload done. Lighter on purpose.', bests: [] } : sessionVerdict(s, recSessions(), exById));
// How much a record went up: "5 kg" or "1 rep".
const pbGain = b => { const w = b.set.w || 0, pw = b.prev.set.w || 0, r = repsOf(b.set, b.ex) - repsOf(b.prev.set, b.ex); return w > pw ? `${fmtKg(+(w - pw).toFixed(2))} kg` : amount(r, b.unit); };
const shortName = n => n.replace(/ \([^)]*\)$/, '');
function ackHtml(s, dur) {
  const v0 = verdictOf(s), nb = v0.bests.length;
  const v = { ...v0, title: nb === 1 ? `${shortName(v0.bests[0].name)}, up ${pbGain(v0.bests[0])}.` : nb > 1 ? `${nb} personal bests.` : v0.title };
  const n = s.entries.length;
  const sets = s.entries.reduce((a, e) => { const ex = exById(e.exId); return a + (ex ? workingSets(e, ex).length : 0); }, 0);
  const mins = dur >= 60 ? Math.round(dur / 60) : null;
  const ps = sessionPlates(s).list;
  const late = .35 + Math.min(.85, ps.length * .08); // the words come once the bar is loaded
  const stat = (val, l, u = '') => `<div><b aria-label="${val}">${rollNum(0, val, late)}${u ? `<small> ${u}</small>` : ''}</b><span class="l">${l}</span></div>`;
  return `<section class="done1" data-kind="${v.kind}"><div class="load">${barbell(ps, 'big')}</div>
    <h1>${rise(v.title, v.bests.length ? 'shine' : '', late)}</h1>${ui.finishNote ? `<p class="lead">${esc(ui.finishNote)}</p>` : ''}
    <div class="stats">${stat(sets, `set${sets === 1 ? '' : 's'}`)}${stat(n, `exercise${n === 1 ? '' : 's'}`)}${mins != null ? stat(mins, 'minutes') : ''}</div></section>${pbList(s, v, late)}`;
}
// Every personal best of the session, from the old record to the new one.
function pbList(s, v = verdictOf(s), late = 0) {
  if (!v.bests.length) return '';
  const n = v.bests.length;
  return `<section class="pbs">${late && n > 1 ? '' : `<h2 ${late ? `class="fade" style="--d:${(late + .4).toFixed(2)}s"` : ''}>${n === 1 ? 'Personal best' : `${n} personal bests`}</h2>`}${v.bests.map((b, i) => {
    const w = b.set.w || 0, pw = b.prev.set.w || 0, r = repsOf(b.set, b.ex), pr = repsOf(b.prev.set, b.ex), heavier = w > pw;
    const gain = heavier ? `+${fmtKg(+(w - pw).toFixed(2))} kg` : `+${amount(r - pr, b.unit)}`, time = !heavier && b.unit === 'sec';
    const [from, to] = heavier ? [pw, fmtKg(w)] : [pr, time ? fmtDur(r) : String(r)];
    const unit = heavier ? `${unitW(b.ex)} × ${esc(setText(b.set, b.ex).split(' × ')[1] || r)}` : `${b.unit ? (b.unit === 'm' ? 'm' : '') : 'reps'}${w ? ` at ${fmtKg(w)} ${unitW(b.ex)}` : ''}`;
    return `<div class="pb1 ${late ? 'fade' : ''}" style="--d:${(late + .5 + i * .14).toFixed(2)}s"><span class="n">${esc(b.name)}</span><span class="v" aria-label="${to}">${late && !time ? rollNum(from, to, late + .75 + i * .14) : to}<small>${unit}</small></span><span class="g">${gain}</span><span class="w">was ${esc(setText(b.prev.set, b.ex))} · ${fmtShort(b.prev.date)}</span></div>`;
  }).join('')}</section>`;
}

// Personal bests among the sets marked done: { setIndex: { w, r, pw, pr, date } } (the record it beat).
function livePbs(s, e, ex) {
  if (!isLift(ex) || s.program?.deload) return {};
  const done = e.sets.map((st, i) => [st, i]).filter(([st]) => st.doneAt);
  const out = {};
  for (const unit of unitsOf(ex)) {
    let ref = bestBefore(ex, recSessions(), s, unit);
    for (const k of pbSets(done.map(([st]) => st), ex, ref, unit)) {
      const [st, i] = done[k], w = st.w || 0, r = repsOf(st, ex);
      out[i] = { w, r, unit, pw: ref.w || 0, pr: ref.r, date: ref.date };
      ref = { w, r };
    }
  }
  return out;
}

// ---------- muscle map card ----------
// A set counts when it was done: reps, a hold (seconds) or a distance.
const countSets = countedSets; // shared with Overview so both count sets the same way
// Muscles you can only see well from one side. Forearms, traps and calves show on both, so they do not count.
const FRONT_M = ['chest', 'fdelt', 'sdelt', 'biceps', 'abs', 'obliques', 'quads', 'adductors', 'tibialis'], BACK_M = ['rdelt', 'triceps', 'lats', 'upperback', 'lowback', 'glutes', 'hams'];
const mainSide = vol => { const sum = l => l.reduce((a, m) => a + (vol[m] || 0), 0); return sum(BACK_M) > sum(FRONT_M) ? 'back' : 'front'; };
function musclesCard(sessions, title, thresholds, unit, extra = '') {
  const vol = muscleVolume(sessions, exById, countSets);
  const total = Object.values(vol).reduce((a, b) => a + b, 0);
  const view = ui.mview || mainSide(vol);
  return `<div class="maphead"><h2>${title}</h2>${segS('mview', [['front', 'Front'], ['back', 'Back']], view)}</div>${extra}
    ${total ? muscleFigure(vol, view, thresholds) + shadeLegend(thresholds, unit) : '<p class="muted">No lifting sets yet.</p>'}`;
}

// ---------- HISTORY ----------
routes.history = function history() {
  const f = ui.histFilter;
  return `${headTab('History')}
  ${seg('histFilter', [['all', 'All'], ['lift', 'Sessions'], ['run', 'Cardio']], f)}
  ${activityList(f)}`;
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
const runCap = r => `${r.type === 'Race' || r.type === 'Treadmill' ? r.type : `${r.type} run`}${r.location ? ` · ${r.location}` : ''}`;
const runWhen = iso => { const d = parseLocal(iso); return `${DAY3[d.getDay()]} ${d.getDate()} ${MON3[d.getMonth()]} · ${fmtTime(iso)}`; };
// The line from the logo, on Run saved only. Not GPS data.
function runLineSvg(anim, thick = 11) {
  const d = 'M8 42 L112 18 L206 56 L342 22';
  return `<svg class="rline" viewBox="0 0 350 66" aria-hidden="true"><g fill="none" stroke-width="${thick}" stroke-linejoin="round" stroke-linecap="round"><path class="bgl" d="${d}"/><path class="live ${anim ? 'go' : ''}" pathLength="1" d="${d}"/></g></svg>`;
}
const runHint = r => {
  if (!(r.distKm > 0 && r.durSec > 0)) return '<div class="rhint wait" id="rhint">Type distance and time. Your pace shows up here.</div>';
  const f = fasterThan(r, S.runs);
  return f ? `<div class="rhint" id="rhint">${icon('faster', 20, 2.4)}<span><b>${f.sec} s/km faster</b> ${esc(f.text)}</span></div>` : '<div id="rhint"></div>';
};
const rpeBar = sel => `<div class="chips rpe">${Array.from({ length: 10 }, (_, i) => {
  const n = i + 1, on = sel === n, fill = sel && n < sel;
  return `<button class="chip ${on ? 'on' : ''} ${fill ? 'fill' : ''}" data-act="chip" data-name="rrpe" data-val="${n}">${n}</button>`;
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
  const filled = r.distKm > 0 && r.durSec > 0;
  const saveBtn = `<button class="btn primary wide" data-act="saveRun" ${filled ? '' : 'disabled'}>${filled ? 'Save' : 'Add distance and time'}</button>`;
  return `<div class="run-theme">
  ${headSub(isNew ? 'Log cardio' : 'Run', isNew ? '#/' : '#/history')}
  ${isNew ? sportSeg(r) : ''}
  <section class="rhero ${r.distKm > 0 || r.durSec > 0 ? '' : 'idle'}" id="rhero" data-filled="${filled ? '1' : ''}">
    <div class="cap"><span id="rcap">${esc(runCap(r))}</span><span id="rwhen">${runWhen(r.date)}</span></div>
    <div class="hero-n"><span id="rdist">${r.distKm > 0 ? r.distKm.toFixed(2) : '0.00'}</span><small>km</small></div>
    <div class="two"><div><b id="pace" class="${filled ? '' : 'none'}">${filled ? fmtPace(r.durSec, r.distKm).replace('/km', '') : '–'}</b><span>pace per km</span></div><div><b id="rtime" class="${r.durSec ? '' : 'none'}">${r.durSec ? fmtDur(r.durSec) : '0:00'}</b><span>time</span></div></div>
    ${runHint(r)}
  </section>
  <section class="form">
    <label>Type</label>${chips('rtype', RUN_TYPES.map(t => [t, t]), r.type)}
    ${r.type === 'Race' ? `<label>Race name</label><input data-run="raceName" value="${esc(r.raceName || '')}" placeholder="e.g. Half marathon">` : ''}
    <div class="grid2">
      <div><label>Distance (km)</label><input class="rfield" inputmode="decimal" data-run="distKm" value="${esc(r.distKm)}" placeholder="0.00"></div>
      <div><label>Duration (h:mm:ss)</label><input class="rfield" inputmode="numeric" data-run="durSec" value="${r.durSec ? fmtDur(r.durSec) : ''}" placeholder="0:00:00"></div>
    </div>
    <span class="rquick">Quick entry: 4530 = 45:30</span>
    <label>Date and time</label><input type="datetime-local" data-run="date" value="${esc(r.date)}">
    <div class="half"><label>Avg HR</label><input inputmode="numeric" data-run="avgHr" value="${esc(r.avgHr)}" placeholder="bpm"></div>
    <label>Effort</label>${rpeBar(r.rpe)}
    <label>Location</label>${even('rloc', LOCS.map(l => [l, l]), r.location)}
    <label>Sleep last night, hours</label>${even('rsleep', SLEEP, r.sleep)}
    <label>Notes</label><textarea data-run="notes" rows="2">${esc(r.notes || '')}</textarea>
  </section>
  ${isNew ? '' : photoBlock(r.id)}
  ${isNew ? `<div class="sticky">${saveBtn}</div>` : `<div class="actions">${saveBtn}</div>`}
  ${isNew ? '' : `<div class="sessactions"><button class="dellink" data-act="delRun" data-id="${esc(r.id)}">Delete run</button></div>`}
  </div>${isNew ? '' : photoViewer()}`;
};
routes.run.solo = id => id === 'new';

// Run · Bike · Swim, on a new entry only (an entry keeps its sport once saved).
const sportSeg = r => `<div class="sportseg">${seg('rsport', [['run', 'Run'], ['bike', 'Bike'], ['swim', 'Swim']], r.sport || 'run')}</div>`;

// Bike or swim: the same blue card and form as a run, with its own fields. Only the time is needed.
function actVals(a) {
  const sp = SPORTS[a.sport];
  const big = a.dist > 0 ? (a.sport === 'swim' ? fmtM(a.dist) : a.dist.toFixed(2)) : a.sport === 'swim' ? '0' : '0.00';
  const rate = actRate(a).replace(/ \/100 m| km\/h/, '');
  return { sp, big, rate, cap: `${actTitle(a)}${a.location ? ` · ${a.location}` : ''}`, any: a.dist > 0 || a.durSec > 0, filled: a.durSec > 0 };
}
function activityForm(a, isNew) {
  const v = actVals(a), sp = v.sp;
  const saveBtn = `<button class="btn primary wide" data-act="saveRun" ${v.filled ? '' : 'disabled'}>${v.filled ? 'Save' : 'Add time'}</button>`;
  return `<div class="run-theme">
  ${headSub(isNew ? 'Log cardio' : sp.noun[0].toUpperCase() + sp.noun.slice(1), isNew ? '#/' : '#/history')}
  ${isNew ? sportSeg(a) : ''}
  <section class="rhero ${v.any ? '' : 'idle'}" id="rhero" data-filled="${v.filled ? '1' : ''}">
    <div class="cap"><span id="rcap">${esc(v.cap)}</span><span id="rwhen">${runWhen(a.date)}</span></div>
    <div class="hero-n"><span id="rdist">${v.big}</span><small>${sp.unit}</small></div>
    <div class="two"><div><b id="pace" class="${v.rate ? '' : 'none'}">${v.rate || '–'}</b><span>${sp.rateLbl}</span></div><div><b id="rtime" class="${a.durSec ? '' : 'none'}">${a.durSec ? fmtDur(a.durSec) : '0:00'}</b><span>time</span></div></div>
  </section>
  <section class="form">
    <label>Where</label>${even('rset', sp.settings.map(s => [s, s]), a.setting)}
    <div class="grid2">
      <div><label>Distance (${sp.unit})</label><input class="rfield" inputmode="${a.sport === 'swim' ? 'numeric' : 'decimal'}" data-run="dist" value="${esc(a.dist)}" placeholder="optional"></div>
      <div><label>Duration (h:mm:ss)</label><input class="rfield" inputmode="numeric" data-run="durSec" value="${a.durSec ? fmtDur(a.durSec) : ''}" placeholder="0:00:00"></div>
    </div>
    <span class="rquick">Quick entry: 4530 = 45:30</span>
    <label>Date and time</label><input type="datetime-local" data-run="date" value="${esc(a.date)}">
    <div class="half"><label>Avg HR</label><input inputmode="numeric" data-run="avgHr" value="${esc(a.avgHr)}" placeholder="bpm"></div>
    <label>Effort</label>${rpeBar(a.rpe)}
    <label>Location</label>${even('rloc', LOCS.map(l => [l, l]), a.location)}
    <label>Notes</label><textarea data-run="notes" rows="2">${esc(a.notes || '')}</textarea>
  </section>
  ${isNew ? `<div class="sticky">${saveBtn}</div>` : `<div class="actions">${saveBtn}</div><div class="sessactions"><button class="dellink" data-act="delAct" data-id="${esc(a.id)}">Delete ${sp.noun}</button></div>`}
  </div>`;
}
function updateActHero(a, hero) {
  const $ = id => document.getElementById(id);
  const v = actVals(a);
  hero.classList.toggle('idle', !v.any);
  $('rdist').textContent = v.big;
  const p = $('pace'); p.textContent = v.rate || '–'; p.classList.toggle('none', !v.rate);
  const t = $('rtime'); t.textContent = a.durSec ? fmtDur(a.durSec) : '0:00'; t.classList.toggle('none', !a.durSec);
  $('rcap').textContent = v.cap;
  if (a.date) $('rwhen').textContent = runWhen(a.date);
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
  hero.classList.toggle('idle', !(r.distKm > 0 || r.durSec > 0));
  $('rdist').textContent = r.distKm > 0 ? r.distKm.toFixed(2) : '0.00';
  const p = $('pace'); p.textContent = filled ? fmtPace(r.durSec, r.distKm).replace('/km', '') : '–'; p.classList.toggle('none', !filled);
  const t = $('rtime'); t.textContent = r.durSec ? fmtDur(r.durSec) : '0:00'; t.classList.toggle('none', !r.durSec);
  $('rcap').textContent = runCap(r);
  if (r.date) $('rwhen').textContent = runWhen(r.date);
  $('rhint').outerHTML = runHint(r);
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
  const f = fasterThan(r, S.runs);
  const race = [...S.races].filter(x => x.date >= today && !x.resultSec).sort((a, b) => (a.date < b.date ? -1 : 1))[0];
  const tile = (val, unit, label) => `<div><b>${val}${unit ? `<small> ${unit}</small>` : ''}</b><span>${label}</span></div>`;
  const tiles = [tile(fmtDur(r.durSec), '', 'time'), tile(fmtPace(r.durSec, r.distKm).replace('/km', ''), '', 'per km')];
  if (r.avgHr) tiles.push(tile(r.avgHr, '', 'avg HR'));
  if (r.rpe) tiles.push(tile(r.rpe, '/10', 'effort'));
  const dist = r.distKm.toFixed(2);
  return `<div class="run-theme rundone">
  <header class="top x"><button class="back" data-act="back" data-h="#/" aria-label="Close">${icon('x', 24, 2)}</button></header>
  <div class="runhero">
    <div class="rhero"><div class="cap"><span>${esc(runCap(r))}${name ? ` · ${name}` : ''}</span><span>${runWhen(r.date)}</span></div>
    <div class="hero-n" aria-label="${dist} km">${rollNum(0, dist, .2)}<small>km</small></div>
    ${runLineSvg(FR)}</div>
    <h1 data-kind="${v.kind}">${rise(v.title, v.kind === 'steps' ? '' : 'shine', .9)}</h1>
    ${f ? `<div class="faster fade" style="--d:1.3s">${icon('faster', 20, 2.4)}<span><b>${f.sec} s/km faster</b> ${esc(f.text)}</span></div>` : ''}
  </div>
  <div class="stats tiles">${tiles.join('')}</div>
  <section class="weekrun"><h2>${fmtKm(wkKm)} km this week <span class="small">${monName} ${fmtKm(monKm)} km</span></h2>${plates(days.map((d, i) => ({ u: perDay[i] / maxD, label: 'MTWTFSS'[i], cls: d === today ? 'today' : '' })))}</section>
  ${race ? `<div class="race"><div class="big">${daysBetween(today, race.date)}</div><div><b>days to ${esc(race.name)}</b><span>${fmtDate(race.date)} · ${esc(race.distKm)} km</span></div></div>` : ''}
  ${photoBlock(r.id)}
  <div class="sticky"><button class="btn primary wide" data-act="runDone">Done</button></div></div>${photoViewer()}`;
};
routes.rundone.solo = () => true;

// ---------- PROGRESS → OVERVIEW (this period vs the one before) ----------
function overviewHtml() {
  const days = ui.ovDays === 90 ? 90 : 30;
  const { windows: w, cur, prev } = overview(S.sessions, S.runs, exById, today(), days, S.activities);
  const range = ([a, b]) => `${fmtShort(a)} – ${fmtShort(b)}`;
  const hm = sec => { if (sec == null) return '–'; const m = Math.round(sec / 60), h = Math.floor(m / 60); return h ? `${h}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`; };
  const km1 = v => +v.toFixed(1), id = v => String(v);
  // Four ways to look at the same period. The chosen one is the hero and the chart.
  const M = {
    sets: { label: 'Sets', unit: 'working sets', c: cur.liftSets, p: prev.liftSets, fmt: id, col: 'var(--accent)' },
    sessions: { label: 'Sessions', unit: 'lifting sessions', c: cur.sessions, p: prev.sessions, fmt: id, col: 'var(--accent)' },
    time: { label: 'Time', unit: 'lifting', c: Math.round((cur.timeSec || 0) / 60) * 60, p: Math.round((prev.timeSec || 0) / 60) * 60, fmt: hm, col: 'var(--accent)' },
    km: { label: 'Km', unit: 'km run', c: km1(cur.km), p: km1(prev.km), fmt: id, col: 'var(--run)' },
  };
  const k = M[ui.ovM] ? ui.ovM : 'sets', m = M[k], d = k === 'km' ? km1(m.c - m.p) : m.c - m.p;
  // Compare only when the period before is complete; someone who just started would otherwise see a rise that is not there.
  const from = compareFrom(S.sessions, S.runs, S.activities, days), fair = !!from && from <= today();
  // Change vs the period before: up in colour, down neutral grey (never red).
  const delta = (x, fmt = id) => (!fair ? '' : x > 0 ? `<em class="up" data-d="${x}">+${fmt(x)}</em>` : x < 0 ? `<em data-d="${x}">−${fmt(-x)}</em>` : '<em data-d="0">same</em>');
  const before = `the ${days} days before`;
  const word = k === 'sets' || k === 'sessions' ? (d > 0 ? 'more' : 'fewer') : d > 0 ? 'more' : 'less';
  const say = !m.p && !m.c ? 'Nothing logged in these days yet' : !fair || !m.p ? `${m.unit} in ${days} days` : d === 0 ? `${m.unit}, the same as ${before}` : `${m.unit}. <span class="${d > 0 ? 'up' : ''}">${m.fmt(k === 'km' ? km1(Math.abs(d)) : Math.abs(d))} ${word}</span> than ${before}`;
  const run = (win) => cumulative(S.sessions, S.runs, exById, win, days)[k];
  const a = run(w.cur), b = run(w.prev);
  const short = k === 'time' ? v => `${Math.round(v / 3600)}h` : k === 'km' ? v => id(km1(v)) : id;
  const full = k === 'time' ? hm : short;
  const tips = a.map((v, i) => `Day ${i + 1}: <b>${full(v)}</b>${fair ? ` now, ${full(b[i])} before` : ''}`);
  const paceD = fair && cur.easyPace != null && prev.easyPace != null ? Math.round(prev.easyPace - cur.easyPace) : null;
  const paceTxt = paceD == null ? '' : paceD > 0 ? `<em class="up" data-d="${paceD}">${paceD} s faster</em>` : paceD < 0 ? `<em data-d="${paceD}">${-paceD} s slower</em>` : '<em data-d="0">same</em>';
  const kv = (l, v, e) => `<div class="kv"><span>${l}</span><span>${e}<b>${v}</b></span></div>`;
  const max = Math.max(1, ...GROUPS_SHOWN.flatMap(g => (fair ? [cur.groups[g], prev.groups[g]] : [cur.groups[g]])));
  // Before and now on one line; the bar between them is the change. Used for muscles and for places.
  // Nothing to compare with yet: one bar from zero.
  const cmp = (l, c, p, mx, attr) => { const x = c / mx * 100, y = fair ? p / mx * 100 : 0;
    return `<div class="mg" ${attr}="${l}"><span>${l}</span><div class="tr"><u class="${fair && c < p ? 'dn' : ''}" style="left:${Math.min(x, y).toFixed(1)}%;width:${Math.abs(x - y).toFixed(1)}%"></u>${fair ? `<s style="left:${y.toFixed(1)}%"></s>` : ''}<i style="left:${x.toFixed(1)}%;--b:${y.toFixed(1)}%"></i></div><span class="n"><b>${c}</b> ${delta(c - p)}</span></div>`; };
  const maxL = Math.max(1, ...LOCS.flatMap(l => (fair ? [cur.loc[l], prev.loc[l]] : [cur.loc[l]])));
  const ups = GROUPS_SHOWN.map(g => [g, cur.groups[g] - prev.groups[g]]).sort((x, y) => y[1] - x[1]), top = ups[0][1] > ups[1][1] ? ups[0] : ['', 0];
  return `<div class="ov" style="--c:${m.col}">
  ${seg('ovDays', [[30, '1 month'], [90, '3 months']], days)}
  <span class="hero-n" data-hero="${m.c}" aria-label="${m.fmt(m.c)}">${k === 'time' ? m.fmt(m.c).replace(/([hm])/g, '<small>$1</small>') : m.fmt(m.c)}</span>
  <p class="hero-l">${say}</p>${from && !fair ? `<p class="ovn">Your first comparison is on ${fmtShort(from)}</p>` : ''}
  ${compareChart(a, fair ? b : null, { color: m.col, fmt: short, tips, from: 'Day 1', to: `Day ${days}`, hint: `<span class="kk"><i style="background:${m.col}"></i>${range(w.cur)}</span>${fair ? `<span class="kk"><i></i>${range(w.prev)}</span>` : ''}` })}
  <div class="cells">${Object.entries(M).map(([key, x]) => `<button class="cell ${key === k ? 'on' : ''}" style="--c:${x.col}" data-act="ovM" data-k="${key}"><span>${x.label}</span><b>${x.fmt(x.c)}</b>${delta(key === 'km' ? km1(x.c - x.p) : x.c - x.p, x.fmt)}</button>`).join('')}</div>
  <h2>${fair && top[1] > 0 ? `${top[0]} ${top[0].endsWith('s') ? 'are' : 'is'} up the most` : 'Muscle groups'}</h2>
  ${GROUPS_SHOWN.map(g => cmp(g, cur.groups[g], prev.groups[g], max, 'data-g')).join('')}
  <div class="key">${fair ? '<span><i></i>Now</span><span><i class="b"></i>Before</span>' : ''}<span>Sets, with core and mobility</span></div>
  <h2>${whereLabel(cur.loc)} <span class="small">where you trained</span></h2>
  ${LOCS.map(l => cmp(l, cur.loc[l], prev.loc[l], maxL, 'data-loc')).join('')}
  <p class="hint">Lifting, runs, rides and swims</p>
  <h2>Running</h2><div style="--c:var(--run)">${kv('Runs', cur.runs, delta(cur.runs - prev.runs))}${kv('Distance', `${km1(cur.km)} km`, delta(km1(km1(cur.km) - km1(prev.km))))}${kv('Easy pace', cur.easyPace == null ? '–' : `${fmtDur(cur.easyPace)} /km`, paceTxt)}</div>
  ${cur.bikes + cur.swims + (fair ? prev.bikes + prev.swims : 0) ? `<h2>Bike and swim</h2><div style="--c:var(--run)">${kv('Bike rides', cur.bikes, delta(cur.bikes - prev.bikes))}${kv('Swims', cur.swims, delta(cur.swims - prev.swims))}${kv('Time', hm(cur.actSec), delta(Math.round((cur.actSec - prev.actSec) / 60) * 60, hm))}</div>` : ''}</div>`;
}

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
    const carry = isCarry(ex), weighted = (carry || ex.format === 'wr') && doneSessions().some(s => { const e = s.entries.find(x => x.exId === ex.id); return e && heaviestSet(e, ex); });
    const metric = !weighted ? 'reps' : carry ? 'top' : ui.progMetric === 'e1rm' ? 'e1rm' : 'top';
    doneSessions().forEach(s => {
      const e = s.entries.find(x => x.exId === ex.id);
      if (!e) return;
      const b = entryBest(e, ex);
      if (!b) return;
      recent.push({ s, e });
      const top = heaviestSet(e, ex);
      let y, what;
      if (metric === 'top' && top) { y = top.w; what = `${fmtKg(top.w)} ${unitW(ex)} × ${esc(top.text || top.r)}`; }
      else if (metric === 'e1rm' && b.w) { y = +e1rm(b.w, b.r).toFixed(1); what = `${fmtKg(b.w)} × ${b.r} → 1RM ${fmtKg(y)}`; }
      else if (metric === 'reps' && carry) { const n = Math.max(0, ...e.sets.map(x => x[ex.by || 'm'] || 0)); if (!n) return; y = n; what = amount(n, ex.by || 'm'); }
      else if (metric === 'reps') { y = b.r; what = `${b.w ? fmtKg(b.w) + ' × ' : ''}${b.r} reps`; }
      else return;
      pts.push({ x: parseLocal(s.start), y, label: `<b>${what}</b> · ${fmtShort(s.start)} · ${esc(s.location || '')}` });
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
    // White ring = a new best on that day.
    let hi = null; pts.forEach(p => { if (hi != null && p.y > hi) p.pb = true; hi = Math.max(hi ?? -Infinity, p.y); });
    const ys = pts.map(p => p.y);
    const first = pts[0], last = pts[pts.length - 1], best = ys.length ? Math.max(...ys) : null;
    const u = metric === 'reps' ? (carry ? (ex.by === 'sec' ? 'sec' : 'm') : 'reps') : unitW(ex);
    const yl = metric === 'reps' ? (carry ? u : 'best reps') : metric === 'e1rm' ? `est. 1RM (${unitW(ex)})` : `heaviest weight (${unitW(ex)})`;
    const up = first && first.y ? Math.round((last.y / first.y - 1) * 100) : null;
    const rows = recent.slice(0, 5).map(({ s, e }) => {
      const n = workingSets(e, ex).length;
      const line = ex.format === 'wr' ? esc(setsLine(e, ex)) : e.sets.map(x => fmtSet(x, ex)).join(', ');
      return `<a class="rs" href="#/session/${esc(s.id)}"><span class="d">${fmtShort(s.start)}</span><span class="v">${line}</span><span class="l">${esc(s.location || '')} · ${plural(n, 'set')}</span></a>`;
    }).join('');
    const lastImb = imb.at(-1);
    exBlock = `
      <div class="phero"><span class="hero-n m">${best != null ? fmtKg(best) : '–'}<small>${u}</small></span>
      <p class="hero-l">${metric === 'top' ? 'Heaviest so far' : metric === 'e1rm' ? 'Best estimated 1RM' : carry ? (u === 'm' ? 'Farthest so far' : 'Longest so far') : 'Most reps'}${up == null || pts.length < 2 ? '' : up > 0 ? `, <span class="up">up ${up}%</span> since ${MONTHS_FULL[first.x.getMonth()]}` : `. Last time ${fmtKg(last.y)}`}</p></div>
      ${weighted && !carry ? segS('progMetric', [['top', 'Weight'], ['e1rm', 'Est. 1RM']], metric) : ''}
      ${lineChart([{ name: ex.name, color: 'var(--accent)', points: pts }], { yLabel: yl, hint: last ? `Last: <b>${fmtKg(last.y)} ${u}</b> · ${fmtShort(isoDate(last.x))}` : '' })}
      ${pts.some(p => p.pb) ? '<div class="legend"><span><i class="pbring"></i>New best</span></div>' : ''}
      ${rows ? `<h2>Last ${Math.min(5, recent.length)} sessions</h2><div class="rows">${rows}</div>` : ''}
      ${imb.length ? `<h2>Right vs left</h2><p class="muted">${Math.abs(lastImb.y) < 1 ? 'Balanced last time.' : `${lastImb.y > 0 ? 'Right' : 'Left'} was ${Math.abs(lastImb.y).toFixed(0)}% stronger last time.`}</p>${lineChart([{ name: 'imbalance', color: 'var(--accent)', points: imb }], { yLabel: '% difference', yFmt: v => `${v > 0 ? '+' : ''}${v}%`, height: 160, hint: 'Above 0%: right side stronger. 0% is balanced.' })}` : ''}`;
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
  // Running is one colour (blue, like the logo). Run type is shown by shape: filled = outdoor, hollow = treadmill, white = race.
  // Treadmill pace is not comparable with outdoor pace, so Outdoor is the default view.
  const paceView = ui.paceView || 'outdoor';
  const paces = S.runs.filter(r => r.distKm > 0 && r.durSec > 0)
    .filter(r => paceView === 'all' || (paceView === 'treadmill' ? r.type === 'Treadmill' : r.type !== 'Treadmill'))
    .map(r => ({ x: parseLocal(r.date), y: r.durSec / r.distKm, color: 'var(--run)', shape: r.type === 'Race' ? 'ring' : r.type === 'Treadmill' ? 'hollow' : 'dot', label: `<b>${fmtPace(r.durSec, r.distKm)}</b> · ${esc(r.distKm)} km · ${fmtShort(r.date)} · ${esc(r.type === 'Race' && r.raceName ? r.raceName : r.type)}` })).sort((a, b) => a.x - b.x);
  const shapesShown = new Set(paces.map(p => p.shape));

  const wkOff = ui.mweek || 0;
  const wkStart = lastWeeks(wkOff + 1)[0];
  const wkSessions = doneSessions().filter(s => weekKey(s.start) === wkStart);
  const muscleBlock = musclesCard(wkSessions, 'Muscles', [3, 6, 9], 'sets', seg('mweek', [[0, 'This week'], [1, 'Last week']], wkOff) + `<p class="hint center">Week of ${fmtShort(wkStart)} · ${plural(wkSessions.length, 'session')}</p>`);
  const tab = ['running', 'overview'].includes(ui.ptab) ? ui.ptab : 'lifts';
  let body;
  if (tab === 'lifts') body = `
    <button class="selectbtn" data-act="openPicker" data-mode="progress"><span>${ex ? esc(ex.name) : 'Choose exercise'}</span>${CHEV}</button>
    ${exBlock}
    ${muscleBlock}
    ${weekBars('sets', weeks, weeks.map(w => setsPerWeek[w]), 'Sets per week', v => plural(v, 'set'))}`;
  else if (tab === 'running') {
    const kms = weeks.map(w => +kmPerWeek[w].toFixed(1)), past = kms.slice(0, -1).filter(v => v > 0), avg = past.length ? past.reduce((a, b) => a + b, 0) / past.length : 0;
    const longest = Math.max(...kms);
    body = `<div class="run-theme">
    <span class="hero-n">${fmtKm(kms.at(-1))}<small>km</small></span><p class="hero-l">this week. ${avg ? `Your usual week is <b>${fmtKm(avg)} km</b>` : 'Your weeks build up here'}</p>
    ${weekBars('km', weeks, kms, '', v => `${fmtKm(v)} km`)}
    <h2>Pace <span class="small">higher is faster</span></h2>
    ${seg('paceView', [['outdoor', 'Outdoor'], ['treadmill', 'Treadmill'], ['all', 'All']], paceView)}
    ${lineChart([{ name: 'pace', color: 'var(--run)', points: paces }], { yLabel: 'min/km', yFmt: v => fmtDur(v), invert: true, trend: true, steps: [5, 10, 15, 30, 60, 120], hint: 'The line is your average, the dots are single runs.' })}
    <div class="legend shapes">${[['dot', 'Outdoor'], ['hollow', 'Treadmill'], ['ring', 'Race']].filter(([k]) => shapesShown.has(k)).map(([k, l]) => `<span><i class="${k}"></i>${l}</span>`).join('')}</div></div>`;
  } else body = overviewHtml();
  return `${headTab('Progress')}
  <div class="tabs">${[['lifts', 'Lifting'], ['running', 'Running'], ['overview', 'Overview']].map(([k, l]) => `<button class="${tab === k ? 'on' : ''}" data-act="ptab" data-k="${k}">${l}</button>`).join('')}</div>
  ${body}
  ${pickerHtml()}${histHtml()}`;
};

// Twelve weeks as plates; the dashed line is the average of the weeks before this one. Tap a week to read it.
function weekBars(key, weeks, vals, title, fmt) {
  const max = Math.max(1, ...vals), past = vals.slice(0, -1).filter(v => v > 0), avg = past.length ? past.reduce((a, b) => a + b, 0) / past.length : 0;
  const sel = ui.wkSel?.key === key ? ui.wkSel.i : null, i = sel ?? vals.length - 1;
  const read = key === 'km' && sel == null ? '<p class="read">The last 12 weeks. Tap one to read it.</p>' : `<p class="read"><b>${fmt(vals[i])}</b> · ${i === vals.length - 1 ? 'this week' : `week of ${fmtShort(weeks[i])}`}${avg && sel == null ? ` · average ${key === 'km' ? fmtKm(avg) : Math.round(avg)}` : ''}</p>`;
  return `<section class="weeks">${title ? `<h2>${title}</h2>` : ''}${read}${plates(vals.map((v, k) => ({ u: v / max, label: k % 4 === 3 ? (k === vals.length - 1 ? 'Now' : fmtShort(weeks[k])) : '&nbsp;', cls: `${k === vals.length - 1 && sel == null ? 'today' : ''} ${sel === k ? 'on' : ''}`, attr: `data-act="wkSel" data-key="${key}" data-i="${k}" aria-label="Week of ${fmtShort(weeks[k])}: ${fmt(v)}"` })), { cls: sel != null ? 'pick' : '', extra: avg ? `<span class="avg" style="top:calc((var(--up) - 4px) * ${(1 - avg / max).toFixed(3)})"></span>` : '' })}</section>`;
}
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
  const head = due ? (lb ? `Backup is ${ago} days old` : 'Not backed up yet') : lb ? `Backed up ${agoTxt}` : 'Nothing to back up yet';
  const photos = S.photos.length ? ` · ${plural(S.photos.length, 'photo')}, ${fmtSize(photosSize())}` : '';
  const g = programNow();
  const race = [...S.races].filter(x => x.date >= today() && !x.resultSec).sort((x, y) => (x.date < y.date ? -1 : 1))[0];
  const bw = [...S.bodyweight].sort((x, y) => (x.date < y.date ? 1 : -1))[0];
  const row = (ic, tone, title, value, attrs, tag = 'a') => `<${tag} class="row ico2" ${attrs}><span class="ic ${tone}">${icon(ic, 21, 1.8)}</span><span class="t">${title}</span><span class="v">${value}</span>${CHEV}</${tag}>`;
  return `${headTab('More')}
  ${CLOUD ? savedHtml() : `<section class="bk ${due ? 'due' : ''}">
    <p class="big">${head}</p>
    <p class="nums">${due ? 'Send a copy off the phone now (Gmail, Drive, WhatsApp). It takes a few seconds.' : `<b>${doneSessions().length}</b> sessions · <b>${S.runs.length}</b> runs · <b>${S.exercises.length}</b> exercises${photos}`}</p>
    <div class="actions"><button class="btn primary" data-act="shareBackup">Share backup</button><button class="btn" data-act="exportJson">Save to phone</button></div>
    <p class="safe">${icon('lock', 15)}Your data lives only on this phone.${when ? ` Last copy ${when}.` : ''}</p>
  </section>`}
  <h2>Your training</h2>
  <div class="list">
    ${row('cal', '', 'Training program', g ? esc(`${g.p.answers.days} × ${g.p.answers.minutes} min`) : 'Optional', 'href="#/program"')}
    ${row('lift', '', 'Exercises', S.exercises.filter(e => !e.archived).length, 'href="#/exercises"')}
    ${row('flag', 'run', 'Races', race ? `${esc(race.name)}, ${daysBetween(today(), race.date)} days` : S.races.length || 'Add a race', 'href="#/races"')}
    ${row('scale', 'grey', 'Body weight', bw ? `${fmtKg(bw.kg)} kg` : '–', 'href="#/body"')}
  </div>
  <h2>Data</h2>
  <div class="list">
    ${CLOUD ? row('save', 'grey', 'Save a copy', '', 'data-act="shareBackup"', 'button') : ''}
    ${row('grid', 'grey', 'Export for Excel', '.csv', 'data-act="exportCsv"', 'button')}
    ${row('import', 'grey', 'Import from Hevy', 'CSV', 'href="#/import"')}
    <label class="row ico2 file"><span class="ic grey">${icon('restore', 21, 1.8)}</span><span class="t">Restore backup</span><span class="v">Replaces all data</span>${CHEV}<input type="file" accept=".json,.txt,application/json,text/plain" id="restoreFile" aria-label="Restore backup"></label>
  </div>
  ${accountHtml(row)}
  <div class="vline"><span>Lift Run Journey ${APP_VERSION}</span><button class="link" data-act="checkUpdate">Check for updates</button></div>`;
};
routes.more.tab = 'more';
routes.more.after = () => {
  const f = document.getElementById('restoreFile');
  if (f) f.onchange = async () => {
    const file = f.files[0];
    if (!file) return;
    try {
      let data = null;
      try { data = JSON.parse(await file.text()); } catch (e) { /* not JSON: refused below */ }
      const wrong = checkBackup(data);
      if (wrong) throw new Error(wrong);
      // Show what is in the file next to what is on the phone, so an old backup is not restored by mistake.
      const n = (arr, f = () => true) => (arr || []).filter(f).length;
      const d = data.data, when = data.exportedAt ? new Date(data.exportedAt) : null;
      const pl = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
      const showAct = n(d.activities) + S.activities.length > 0; // bike and swim only when there are any
      const col = (head, ses, runs, act, bw, ph) => `<div><b>${head}</b>${pl(ses, 'session')}<br>${pl(runs, 'run')}<br>${showAct ? `${act} bike/swim<br>` : ''}${bw} body weight<br>${pl(ph, 'photo')}</div>`;
      const cmp = `<div class="cmp">${col('In the backup', n(d.sessions, x => x.status === 'done'), n(d.runs), n(d.activities), n(d.bodyweight), n(d.photos))}${col('On this phone now', doneSessions().length, S.runs.length, S.activities.length, S.bodyweight.length, S.photos.length)}</div>`;
      const msg = `Backup${when ? ` from ${fmtDate(isoDate(when))} ${isoDateTime(when).slice(11)}` : ''}. It replaces ALL data ${CLOUD ? 'in your account' : 'on this phone'}.`;
      if (!(await ask(msg, { title: 'Restore this backup?', ok: 'Replace all data', danger: true, html: cmp }))) { f.value = ''; return; }
      const old = Object.fromEntries(await Promise.all(STORES.map(async s => [s, await db.all(s)])));
      await db.replaceAll(data.data);
      try { await load(); } catch (e) { // the app cannot start with this file: put the old data back
        await db.replaceAll(old); await load();
        throw new Error('This backup cannot be opened. Nothing on this phone was changed.');
      }
      toast('Backup restored');
      rerender();
    } catch (e) { f.value = ''; tell(e.message, 'Restore failed'); }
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
    const offer = S.meta.programOfferHidden ? '' : `<div class="offer"><a href="#/program"><b>Want a training program?</b><span>7 questions, about a minute. Optional.</span></a><button class="xx" data-act="hideOffer" aria-label="Not now">×</button></div>`;
    return `<h1>Today’s session</h1>${offer}`;
  }
  const dp = draft.program, on = dp && !dp.free;
  return `<button class="dayhead" data-act="openDaySheet"><h1>${esc(on ? g.sessions[dp.day].name : 'Free session')}</h1>${CHEV}<p class="lead">${on ? `Program #${dp.day + 1} · ${esc(g.p.answers.split || 'Full body')} · ${weekLabel(g)}` : 'The program waits for your next session'}</p></button>
    <div class="freelink">${on ? '<button class="link" data-act="pickDay" data-i="free">Free session instead</button>' : `<button class="link" data-act="pickDay" data-i="${g.today}">Back to Program #${g.today + 1}</button>`}</div>
    ${on && g.deload ? '<p class="deloadnote"><b>Deload week.</b> Half the sets, same weights, stop 3–4 reps before failure. Lighter on purpose: it helps you come back stronger.</p>' : ''}`;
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
  delete np.suggest; delete np.kept; // before v5.7: one question at a time ("was skipped twice. Replace it?")
  if (JSON.stringify(np) !== JSON.stringify(p)) await setMeta('program', lightReps(np));
}

// Names of the program's exercises that were left out of the last 2 sessions that had them, and not done since.
function skippedNow() {
  const nameOf = id => exById(id)?.name, doneIn = s => s.entries.filter(e => countedSets(e, exById(e.exId) || {}) > 0).map(e => nameOf(e.exId));
  const done = sortByStart(doneSessions()), list = s => s.program.dayIds || s.program.planned;
  const prog = done.filter(s => s.program && !s.program.free && !s.program.deload);
  return skippedTwice(prog.map(s => ({ plannedNames: list(s).map(nameOf), doneNames: doneIn(s) })))
    .filter(n => { const last = prog.filter(s => list(s).some(id => nameOf(id) === n)).at(-1); return !done.some(s => s.start > last.start && doneIn(s).includes(n)); });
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
    return `<header class="top sub"><button class="back" data-act="pfMachines" aria-label="Back">${BACK}</button><h1>Which machines?</h1><p class="lead">All are ticked when you choose Machines. Untick what your gym does not have.</p></header>
    <div class="list mlist">${MACHINES.map(([l]) => `<button class="row" data-act="pf" data-k="noMachines" data-v="${esc(l)}"><span>${esc(l)}</span><span class="ck ${f.noMachines.includes(l) ? 'off' : ''}">✓</span></button>`).join('')}</div>
    <div class="actions"><button class="btn primary wide" data-act="pfMachines">Done</button></div>`;
  }
  const one = k => v => String(f[k]) === String(v);
  const many = k => v => f[k].includes(v);
  const splits = SPLIT_OPTIONS[f.days];
  const runs = Math.round(f.runsPerWeek || 0);
  return `${headSub('Training program', '#/more', '7 questions · about a minute. Change them any time. A program is a suggestion: you can still change every session.')}
  <section class="pq">
    <label>Main goal</label>${pchips('goal', ['Build muscle', 'Get stronger', 'Lose fat'].map(x => [x, x]), one('goal'))}
    <label>How long have you been lifting?</label>${pchips('exp', ['Under 1 year', '1–3 years', 'Over 3 years'].map(x => [x, x]), one('exp'))}
    <label>Days per week</label>${pchips('days', [2, 3, 4, 5, 6].map(x => [x, String(x)]), one('days'))}
    ${splits.length > 1 ? `<label>Split</label>${pchips('split', splits.map(x => [x, x]), one('split'))}<p class="hint">${f.split === 'Full body' ? `Full body trains each muscle ${f.days} times a week — it favours your priorities most often.` : 'Each muscle gets fewer days a week; priorities get extra sets less often.'}</p>` : ''}
    <label>Time per session</label>${pchips('minutes', [45, 60, 75, 90].map(x => [x, `${x} min`]), one('minutes'))}
  </section>
  <section class="pq">
    <label>Priority muscles</label><p class="hint">Up to 2. Every other muscle is still trained at least once a week.</p>${pchips('prio', PRIORITIES.map(x => [x, x]), many('prio'))}
    <label>Equipment you have</label>${pchips('equip', EQUIPMENT.map(x => x), many('equip'))}${f.equip.includes('machine') ? '<button class="link" data-act="pfMachines">Which machines?</button>' : ''}
    <label>Cardio per week</label>${pchips('cardio', ['None', '1–2', '3–4', '5+'].map(x => [x, x]), one('cardio'))}${runs ? `<p class="auto">From your logged cardio: about ${runs} a week</p>` : ''}
    <label>Anything to go easy on? <span class="opt">optional</span></label>${pchips('easy', ['Knees', 'Lower back', 'Shoulders', 'Wrists'].map(x => [x, x]), many('easy'))}<p class="hint">If something hurts, check with a professional.</p>
    ${f.avoid?.length ? `<label>Not in your program</label><p class="hint">Exercises you replaced or removed. Tap × to bring one back.</p><div class="chips">${f.avoid.map(n => `<button class="chip" data-act="pfUnavoid" data-v="${esc(n)}">${esc(n)} ×</button>`).join('')}</div>` : ''}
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
  const upd = recent.length ? `<section class="card upd"><b>Updated this week</b>${recent.map(c => `<div class="ur"><span>${esc(c.text)}</span><a data-act="progUndo" data-i="${c.i}">Undo</a></div>`).join('')}</section>` : '';
  const strong = a.goal === 'Get stronger' ? Object.keys(p.prevReps || {}).map(id => exById(id)?.name).filter(Boolean) : [];
  const nSets = g.deload ? deloadSets(g.sets) : g.sets;
  const skipped = skippedNow();
  const row = (x, i) => {
    const ex = byExName(x.n), open = ui.progOpen === x.n;
    return `<div class="row ${open ? 'open' : ''}" data-act="progOpen" data-n="${esc(x.n)}"><div><button class="nm" data-act="progOpen" data-n="${esc(x.n)}" aria-expanded="${open}"><b>${esc(x.n)}</b></button><span class="small">${MUSCLE_LABEL[x.m]}${g.prioM.includes(x.m) ? ' · priority' : ''}</span>${skipped.includes(x.n) ? skipLine(x.n, open) : ''}</div><div class="right"><b>${plural(nSets, 'set')}</b><span>${!ex ? '' : isCarry(ex) ? '' : `${ex.repMin}–${ex.repMax} reps`}</span></div>${open ? exTools({ mv: 'progMv', swap: 'progSwap', rm: 'progRm' }, i, day.items.length, `data-n="${esc(x.n)}"`) : ''}</div>`;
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
  return `${headSub(esc(a.split || 'Full body'), '#/more', `${esc(a.days)} × ${esc(a.minutes)} min · ${esc(a.goal)} · ${weekLabel(g)}${g.prio.length ? `<br>Priority: ${g.prio.map(esc).join(' and ')}` : ''}`)}
  ${upd}
  <div class="seg progseg">${g.sessions.map((_, i) => `<button class="${i === show ? 'on' : ''}" data-act="progDay" data-i="${i}">${g.sessions.length <= 3 ? 'Program ' : ''}#${i + 1}${i === g.today ? '<span class="dot"></span>' : ''}</button>`).join('')}</div>
  <h2>${esc(day.name)} <span class="small">${show === g.today ? 'next · ' : ''}${day.items.length} exercises</span></h2>
  <div class="list">${day.items.map(row).join('')}</div>
  <details class="whyp"><summary>Why this program</summary><ul>${why.map(w => `<li>${esc(w)}</li>`).join('')}</ul></details>
  <div class="sessactions"><button class="btn wide" data-act="progEdit">Change answers</button><button class="dellink" data-act="progStop">Stop program</button></div>${swapHtml()}`;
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

// Changes the locked list of this cycle. fn(g, answers) returns the new list, or null when it cannot be changed.
// avoid: a name that is not chosen again until it is brought back (in Change answers, or by picking it in Replace).
function editProgram(fn, { avoid = null, back = null } = {}) {
  const p = lockFor(progState());
  if (!p.lock) return false;
  const answers = { ...p.answers, avoid: [...new Set([...(p.answers.avoid || []), ...(avoid ? [avoid] : [])])].filter(n => n !== back) };
  const g = fn(p.lock.g, answers);
  if (!g) return false;
  setMeta('program', lightReps({ ...p, answers, lock: { ...p.lock, g } }));
  return true;
}
// The next Plan uses the new list.
const dropDraftDay = () => { if (draft?.program && !draft.program.free) { draft = null; setMeta('draft', null); } };
// One exercise of the program replaced in every session that has it, until this cycle ends.
function replaceInProgram(ex, choice) {
  const day = draft?.program && !draft.program.free ? draft.program.day : null;
  const was = programNow();
  if (!editProgram((g, answers) => replaceInLock(g, answers, ex.name, choice.name).g, { avoid: ex.name, back: choice.name })) return;
  // A plan that is being built keeps its place, sleep and other changes: only this exercise is swapped.
  const now = programNow(), i = day != null ? was.sessions[day].items.findIndex(x => x.n === ex.name) : -1, id = i >= 0 ? byExName(now.sessions[day].items[i]?.n || '')?.id : null;
  if (id) swapIn(draft, ex.id, id);
  if (draft) saveDraft();
  toast('Replaced in your program');
}
// One exercise for another in a list of ids, and in the program day it belongs to (so the day still counts as done).
function swapIn(d, from, to) {
  const put = a => (a || []).map(x => (x === from ? to : x));
  if (d.exIds) d.exIds = [...new Set(put(d.exIds))];
  if (d.dayIds) d.dayIds = put(d.dayIds);
  if (d.planned) d.planned = put(d.planned);
  if (d.program) swapIn(d.program, from, to);
}

// Get stronger: the two main lifts use 3–6 reps; their own ranges come back when the program stops or changes goal.
function restoreReps(p) {
  for (const [id, [lo, hi]] of Object.entries(p?.prevReps || {})) { const ex = exById(id); if (ex) { ex.repMin = lo; ex.repMax = hi; save('exercises', ex); } }
}

// Exercises list / edit
routes.exercises = function exercises() {
  const block = (k, title) => {
    const arr = S.exercises.filter(e => e.kind === k).sort((a, b) => a.name.localeCompare(b.name));
    return `<h2>${title}</h2><div class="list">${arr.map(e => `<a class="row" href="#/exercise/${esc(e.id)}"><div><b class="${e.archived ? 'muted' : ''}">${esc(e.name)}</b><span class="muted small">${esc(e.group)} · ${esc(e.equipment)}${e.unilateral || e.perSide ? ' · L/R' : ''}${e.load === 'total' ? ' · total 2 DB' : ''}${e.archived ? ' · hidden' : ''}</span></div>${CHEV}</a>`).join('')}</div>`;
  };
  return `${headSub('Exercises', '#/more')}
  <div class="actions"><button class="btn" data-act="newEx">New exercise</button></div>
  ${block('lift', 'Lifts')}${block('core', 'Core')}${block('mobility', 'Mobility')}`;
};
routes.exercises.tab = 'more';

routes.exercise = function exercise(id) {
  const e = exById(id);
  if (!e) return '<p>Not found.</p>';
  ui.exEdit = e;
  const opt = (field, list, val) => chips(`ex:${field}`, list.map(x => (Array.isArray(x) ? x : [x, x])), val);
  return `${headSub('Edit exercise', '#/exercises')}
  <section class="form">
    <label>Name</label><input data-exf="name" value="${esc(e.name)}">
    <label>Kind</label>${opt('kind', [['lift', 'Lift'], ['core', 'Core'], ['mobility', 'Mobility']], e.kind)}
    <label>Log as</label>${opt('format', [['wr', 'Weight + reps'], ['r', 'Reps only'], ['hold', 'Hold (sec)'], ['dist', 'Distance (m)'], ['carry', 'Weight + distance or time']], e.format)}
    ${isCarry(e) ? `<label>Weight entered as</label>${opt('load', [['single', 'One weight'], ['total', 'Total of 2 dumbbells']], e.load)}` : `<label>Left / right separately</label>${opt('unilateral', [[true, 'Yes'], [false, 'No']], !!(e.unilateral || e.perSide))}`}
    ${e.format === 'wr' ? `
      <label>Equipment</label>${opt('equipment', [['dumbbell', 'dumbbell'], ['barbell', 'barbell'], ['machine', 'machine'], ['cable', 'cable'], ['smith', 'smith machine'], ['bodyweight', 'bodyweight']], e.equipment)}
      ${['machine', 'cable', 'smith'].includes(e.equipment) ? `<p class="muted small">Weight step: ${esc(e.step)} kg (${e.equipment === 'smith' ? '5 kg plate each side' : 'gym stacks go up 5 kg'}).</p>` : `
      <label>Weight entered as</label>${opt('load', [['single', 'Per dumbbell / stack'], ['total', 'Total of 2 dumbbells']], e.load)}
      <label>Weight step (kg)</label>${opt('step', [[1.5, '1.5'], [2, '2'], [2.5, '2.5'], [3, '3']], e.step)}`}
      ${e.load === 'total' ? `<p class="muted small">Recommendation step = ${effStep(e)} kg total (${esc(e.step)} kg per dumbbell).</p>` : ''}` : ''}
    <label>Muscle group</label>${opt('group', GROUPS, e.group)}
    ${e.kind === 'lift' && !isCarry(e) ? `<div class="grid2"><div><label>Rep range min</label><input inputmode="numeric" data-exf="repMin" value="${esc(e.repMin)}"></div><div><label>Rep range max</label><input inputmode="numeric" data-exf="repMax" value="${esc(e.repMax)}"></div></div>` : ''}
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
  const next = list.find(x => x.date >= today() && !x.resultSec);
  const r = ui.raceEdit || { id: null, name: '', date: '', distKm: '', targetSec: null, resultSec: null };
  return `<div class="run-theme">${headSub('Races', '#/more')}
  ${next ? `<div class="race first"><div class="big">${daysBetween(today(), next.date)}</div><div><b>days to ${esc(next.name)}</b><span>${fmtDate(next.date)} · ${esc(next.distKm)} km${next.targetSec ? ` · target ${fmtDur(next.targetSec)}` : ''}</span></div></div>` : ''}
  <div class="list">${list.map(x => `<button class="row" data-act="editRace" data-id="${esc(x.id)}"><div><b>${esc(x.name)}</b><span class="small">${fmtDate(x.date)} · ${esc(x.distKm)} km</span></div><div class="right">${x.resultSec ? `<b>${fmtDur(x.resultSec)}</b><span>result</span>` : x.targetSec ? `<b class="muted">${fmtDur(x.targetSec)}</b><span>target</span>` : ''}</div></button>`).join('') || '<p class="muted">No races yet.</p>'}</div>
  <section class="card form"><h3>${r.id ? 'Edit race' : 'Add race'}</h3>
    <label>Name</label><input id="rcName" value="${esc(r.name)}" placeholder="e.g. 10K race">
    <div class="grid2">
      <div><label>Date</label><input id="rcDate" type="date" value="${esc(r.date)}"></div>
      <div><label>Distance (km)</label><input id="rcDist" inputmode="decimal" value="${esc(r.distKm)}"></div>
      <div><label>Target (h:mm:ss)</label><input id="rcTarget" value="${r.targetSec ? fmtDur(r.targetSec) : ''}" placeholder="optional"></div>
      <div><label>Result (h:mm:ss)</label><input id="rcResult" value="${r.resultSec ? fmtDur(r.resultSec) : ''}" placeholder="after the race"></div>
    </div>
    <div class="actions"><button class="btn primary" data-act="saveRace">Save</button>${r.id ? `<button class="btn ghost" data-act="cancelRace">Cancel</button><button class="btn danger" data-act="delRace" data-id="${esc(r.id)}">Delete</button>` : ''}</div>
  </section></div>`;
};
routes.races.tab = 'more';

// Body weight. Neutral words: the app does not judge up or down.
const bwSay = l => { const d = +(l[0].kg - l.at(-1).kg).toFixed(1); return d === 0 ? `Same as ${fmtShort(l.at(-1).date)}` : `<b>${Math.abs(d)} kg</b> ${d < 0 ? 'lighter' : 'heavier'} than ${fmtShort(l.at(-1).date)}`; };
routes.body = function body() {
  const list = [...S.bodyweight].sort((a, b) => (a.date < b.date ? 1 : -1));
  const pts = [...list].reverse().map(b => ({ x: parseLocal(b.date), y: b.kg, label: `<b>${esc(b.kg)} kg</b> · ${fmtShort(b.date)}` }));
  return `${headSub('Body weight', '#/more')}
  ${list.length ? `<div class="phero"><span class="hero-n m">${fmtKg(list[0].kg)}<small>kg</small></span><p class="hero-l">${fmtDate(list[0].date)}${list.length > 1 ? `. ${bwSay(list)}` : ''}</p></div>${lineChart([{ name: 'kg', color: 'var(--accent)', points: pts }], { yLabel: 'kg', hint: '' })}` : ''}
  <section class="card form"><div class="grid2"><div><label>Date</label><input id="bwDate" type="date" value="${today()}"></div><div><label>kg</label><input id="bwKg" inputmode="decimal" placeholder="71.5"></div></div>
  <div class="actions"><button class="btn primary" data-act="saveBw">Add weight</button></div></section>
  <div class="list">${list.map(b => `<div class="row"><span>${fmtDate(b.date)}</span><span class="bwv"><b>${esc(b.kg)} kg</b><button class="icon bare" data-act="delBw" data-id="${esc(b.id)}" aria-label="Delete">${XX}</button></span></div>`).join('')}</div>`;
};
routes.body.tab = 'more';

// Hevy import
routes.import = function imp() {
  const h = ui.hevy;
  return `${headSub('Import from Hevy', '#/more')}
  <section class="card form">
    <p>In Hevy: Profile → Settings → Export &amp; Import Data → Export Workouts. Then pick the CSV file here.</p>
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
    checkDraft();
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
    else if (name === 'progMetric') { ui.progMetric = v; ui.fresh = true; }
    else if (name === 'paceView') { ui.paceView = v; ui.fresh = true; }
    else if (name === 'ovDays') { ui.ovDays = +v; ui.fresh = true; }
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
    } else if (name.startsWith('carry:')) {
      const s = S.sessions.find(x => x.id === current.args[0]), e = s.entries[+name.split(':')[1]], ex = exById(e.exId);
      e.by = ex.by = v; save('exercises', ex); save('sessions', s); // numbers already typed stay in their set
    } else if (name.startsWith('sloc:')) {
      const s = S.sessions.find(x => x.id === name.split(':')[1]);
      s.location = v; save('sessions', s); toast('Location updated');
    } else if (name === 'rsport') {
      // Time, date, heart rate, effort, location and notes carry over; a distance does not (km vs m).
      const r = ui.runEdit;
      if (r.sport !== v) { r.sport = v; r.dist = null; r.setting = v === 'run' ? null : SPORTS[v].settings[0]; }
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
  histMore: () => { ui.histMonths = (ui.histMonths || 3) + 3; rerender(); },
  homeDay: el => { ui.homeDay = ui.homeDay === el.dataset.i ? null : el.dataset.i; rerender(); },
  wkSel: el => { const i = +el.dataset.i, k = el.dataset.key; ui.wkSel = ui.wkSel?.key === k && ui.wkSel.i === i ? null : { key: k, i }; rerender(); },
  ovM: el => { ui.ovM = el.dataset.k; ui.fresh = true; rerender(); },
  tg: el => { ui[el.dataset.k] = !ui[el.dataset.k]; rerender(); },
  exOpen: el => { const s = S.sessions.find(x => x.id === current.args[0]), e = s.entries[+el.dataset.e], o = openSet(s); if (o.has(e)) o.delete(e); else { o.add(e); ui.sOpen.pin.add(e); } rerender(); },
  exMore: el => { const s = S.sessions.find(x => x.id === current.args[0]), e = s.entries[+el.dataset.e]; ui.exMore = ui.exMore === e ? null : e; rerender(); },
  restOpen: el => { ui.restOpen = ui.restOpen === +el.dataset.e ? null : +el.dataset.e; rerender(); },
  showHist: el => { ui.hist = el.dataset.id; ui.histTab = 'records'; openSheet(); rerender(); },
  histTab: el => { ui.histTab = el.dataset.k; rerender(); },
  closeHist: () => closeSheet(),
  noop: () => {},
  ptab: el => { ui.ptab = el.dataset.k; ui.fresh = true; rerender(); window.scrollTo(0, 0); },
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
  progDay: el => { ui.progDay = +el.dataset.i; ui.progOpen = null; rerender(); },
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
  progOpen: el => { ui.progOpen = ui.progOpen === el.dataset.n ? null : el.dataset.n; rerender(); },
  progMv: el => { const day = ui.progDay ?? programNow().today; if (editProgram(g => moveInLock(g, day, el.dataset.n, +el.dataset.d))) dropDraftDay(); rerender(); },
  progSwap: el => openSwap(byExName(el.dataset.n), 'program'),
  progRm: async el => {
    const { n } = el.dataset;
    if (!(await ask('It leaves every program day. You can bring it back in Change answers.', { title: `Remove ${n}?`, ok: 'Remove', danger: true }))) return;
    if (!editProgram(g => removeFromLock(g, n), { avoid: n })) { tell('A program day needs at least one exercise. Replace it instead.'); return; }
    dropDraftDay(); ui.progOpen = null; toast('Removed from the program'); rerender();
  },
  planOpen: el => { ui.planOpen = ui.planOpen === el.dataset.id ? null : el.dataset.id; rerender(); },
  swapPlan: el => openSwap(exById(draft.exIds[+el.dataset.i]), 'plan'),
  swapSkipped: el => openSwap(byExName(el.dataset.n), 'program'),
  swapEntry: el => { const s = S.sessions.find(x => x.id === current.args[0]), i = +el.dataset.i; openSwap(exById(s.entries[i].exId), 'session', i); },
  closeSwap: () => closeSheet(),
  swapPick: el => {
    const { ex: from, scope, i } = ui.swap, to = el.dataset.id;
    if (scope === 'program') { replaceInProgram(exById(from), exById(to)); ui.progOpen = null; }
    else if (scope === 'plan') { swapIn(draft, from, to); saveDraft(); ui.planOpen = null; toast('Replaced for this session'); }
    else swapEntry(S.sessions.find(x => x.id === current.args[0]), i, to);
    closeSheet();
  },
  pfUnavoid: el => { ui.progForm.avoid = ui.progForm.avoid.filter(x => x !== el.dataset.v); rerender(); },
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
      s.program = { ...draft.program, planned: [...draft.exIds], name: programNow()?.sessions[draft.program.day]?.name };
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
  done: el => {
    const top = b => b.closest('.setrow').getBoundingClientRect().top; // the row, not the button: the button is mid-press
    const y = top(el), { e, s } = el.dataset;
    tickSet(el);
    const b = document.querySelector(`button.done[data-e="${e}"][data-s="${s}"]`), dy = b ? top(b) - y : 0;
    if (Math.abs(dy) > 1) window.scrollBy(0, dy); // cards above may have folded: the row you tapped stays under your finger
  },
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
    let msg = '';
    if (s.program && !s.program.free && progState()) {
      const day = s.program.dayIds || s.program.planned;
      const done = day.filter(id => s.entries.some(e => e.exId === id && countedSets(e, exById(id) || {}) > 0)).length;
      if (day.length && done >= Math.ceil(day.length / 2)) { setMeta('program', { ...progState(), next: s.program.day + 1 }); adaptProgram(); }
      else { s.program = { ...s.program, free: true }; save('sessions', s); msg = `Saved. Program #${(programNow()?.today ?? s.program.day) + 1} is still next`; }
    }
    ui.justFinished = s.id;
    ui.finishNote = msg;
    // Home rolls from the week's sets before this session to the new total, once, the next time it opens.
    const wk = weekKey(nowIso()); if (weekKey(s.start) === wk) saveRoll(wk, setsIn(doneSessions().filter(x => x.id !== s.id && weekKey(x.start) === wk)));
    goReplace(`#/session/${s.id}`);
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
    if (!r.date) { tell('Date and time are needed.'); return; }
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
  seeSession: () => { ui.justFinished = null; ui.mview = null; render(current.fn, current.args, true); window.scrollTo(0, 0); },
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
    try { await reg.update(); } catch (e) { toast(navigator.onLine ? 'Could not check for updates. Try again later.' : 'No internet. Try again when you\'re online.'); return; }
    if (reg.installing || reg.waiting) { toast('Updating…'); return; }
    toast(`You're on the latest version (${APP_VERSION})`);
  },
  signIn: el => {
    if (!navigator.onLine) { toast('No internet. Try again when you\'re online.'); return; }
    el.disabled = true; loginNote = '';
    location.href = 'api/login';
  },
  tryAgain: async () => { ui.arrive = { ...ui.arrive, stuck: false }; rerender(); await syncNow(); },
  keepOne: async el => {
    const { account, resolve } = ui.choose, which = el.dataset.which, name = which === 'account' ? 'this phone' : 'your account';
    if (!(await ask(`The training ${which === 'account' ? 'on' : 'in'} ${name} is replaced. A copy goes to your downloads first.`, { title: `Keep ${which === 'account' ? 'your account' : 'this phone'}?`, ok: 'Keep' }))) return;
    const { name: file, json } = backupFile(which === 'account' ? null : account);
    downloadFile(file, json, 'application/json');
    ui.choose = null; resolve(which); goTab('#/');
  },
  signOut: async () => {
    await syncNow();
    if (saved.waiting) { tell(navigator.onLine ? 'Try again in a moment.' : 'Connect to the internet first.', `${saved.waiting} not saved yet`); return; }
    if (!(await ask('', { title: 'Sign out?', ok: 'Sign out' }))) return;
    if (!(await signOut())) { toast('No internet. Try again when you\'re online.'); return; }
    acct = { ...acct, out: true }; setAccount(acct); ui.people = null; loginNote = '';
    goTab('#/');
  },
  invite: async () => {
    const el = document.getElementById('inviteEmail'), email = el.value.trim();
    if (!email) { el.focus(); return; }
    const r = await people(today().slice(0, 7), 'POST', email);
    if (r.error) { toast(peopleError(r.error)); return; }
    el.value = ''; ui.people = r; redrawPeople(); toast('Added. Now send them the link.');
  },
  uninvite: async el => {
    const { email } = el.dataset;
    if (!(await ask(`${email} can no longer sign in. Their training is deleted after 30 days.`, { title: 'Remove this person?', ok: 'Remove', danger: true }))) return;
    const r = await people(today().slice(0, 7), 'DELETE', email);
    if (r.error) { toast(peopleError(r.error)); return; }
    ui.people = r; redrawPeople(); toast('Removed');
  },
  sendLink: async () => {
    const url = `${location.origin}/`;
    try {
      if (navigator.share) await navigator.share({ title: 'Lift Run Journey', text: 'Your invitation to Lift Run Journey. Sign in with your Google account.', url });
      else { await navigator.clipboard.writeText(url); toast('Link copied'); }
    } catch (e) { if (e?.name !== 'AbortError') tell(url, 'Send this link'); }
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
function backupFile(from) {
  const data = {};
  for (const s of STORES) data[s] = from ? from[s] : s === 'meta' ? Object.entries(S.meta).filter(([k]) => k !== 'lastBackup').map(([id, value]) => ({ id, value })) : S[s];
  const name = `lift-run-journey-backup-${nowIso().replace(':', '')}.json`;
  return { name, json: JSON.stringify({ app: 'lift-run-journey', version: 1, appVersion: APP_VERSION, exportedAt: new Date().toISOString(), data }) };
}

function addEntry(s, exId) { s.entries.push(newEntry(s, exId, s.entries.length)); }
function newEntry(s, exId, position) {
  const ex = exById(exId);
  const learned = learnFactors(recSessions(), S.exercises);
  const rec = recommend(ex, { location: s.location, sleep: s.sleep, start: s.start, position }, { sessions: recSessions(), runs: S.runs, activities: S.activities, learned });
  const n = rec.kind === 'rec' ? rec.sets : rec.kind === 'last' && rec.last ? rec.last.sets.length : 2;
  return { exId, order: position, target: rec.kind === 'none' ? null : rec, sets: Array.from({ length: Math.max(1, n) }, () => ({ drop: [] })), note: '', rest: ex.rest ?? DEFAULT_REST, restFrom: ex.rest != null ? 'last' : 'default' };
}
// Another exercise in place of one in a session. Sets that were already logged stay, and the new one comes right after them.
function swapEntry(s, i, exId) {
  const old = s.entries[i], logged = old.sets.filter(hasSet), e = newEntry(s, exId, i);
  e.sets = Array.from({ length: Math.max(1, old.sets.length - logged.length) }, () => ({ drop: [] }));
  if (logged.length) old.sets = logged; else if (s.program) swapIn(s.program, old.exId, exId);
  s.entries.splice(i + (logged.length ? 1 : 0), logged.length ? 0 : 1, e);
  s.entries.forEach((x, k) => { x.order = k; });
  const open = openSet(s); open.delete(old); open.add(e); ui.exMore = null;
  save('sessions', s); toast('Replaced for this session');
}
function openSwap(ex, scope, i = null) { if (!ex) return; ui.swap = { ex: ex.id, scope, i }; openSheet(); rerender(); }

// Drop empty sets (never ticked and no values) and empty exercises.
const hasSet = st => st.doneAt || ['w', 'r', 'rL', 'rR', 'sec', 'secL', 'secR', 'm'].some(k => st[k] != null);
function cleanSession(s) {
  s.entries.forEach(e => { e.sets = e.sets.filter(hasSet); e.sets.forEach(st => { st.drop = (st.drop || []).filter(d => ['w', 'r', 'rL', 'rR'].some(k => d[k] != null)); }); });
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
// Ticks a set done (or not done).
const tickSet = el => withEntry(el, (s, e) => {
  const si = +el.dataset.s, st = e.sets[si];
  if (st.doneAt) { delete st.doneAt; return; }
  const d = setDefaults(s, e, si);
  for (const k of ['w', 'r', 'rL', 'rR', 'sec', 'secL', 'secR', 'm']) if (st[k] == null && d[k] != null) st[k] = d[k];
  st.doneAt = Date.now();
  ui.justDone = `${el.dataset.e}:${si}`; ui.newPlate = +el.dataset.e;
  if (livePbs(s, e, exById(e.exId))[si]) { ui.pbShow = ui.justDone; try { navigator.vibrate?.([14, 70, 26]); } catch (err) { /* no vibration here */ } }
  const o = openSet(s);
  // Moved on to this exercise: finished ones fold to one line with their result, unless you opened them yourself.
  if (s.status !== 'done') for (const x of [...o]) if (x !== e && entryDone(x) && !ui.sOpen.pin.has(x)) { o.delete(x); (ui.folded ??= new Set()).add(x); }
  // Last set of this exercise: the next unfinished one opens below. This one stays open.
  if (entryDone(e)) { const nx = s.entries.slice(+el.dataset.e + 1).find(x => !entryDone(x)) || s.entries.find(x => !entryDone(x)); if (nx) o.add(nx); }
});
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
    if (el.dataset.f === 'sec' && isCarry(exById(e.exId))) { target.sec = parseCarry(el.value); saveSoon('sessions', s); return; }
    const v = num(el.value);
    target[el.dataset.f] = el.dataset.f === 'w' || el.dataset.f === 'm' || v == null ? v : Math.round(v);
    saveSoon('sessions', s);
  }
});

// Show the parsed duration as h:mm:ss once the field is left, so a typo is visible right away.
document.addEventListener('focusout', ev => {
  const el = ev.target;
  if (el.dataset?.f === 'sec' && el.value && current?.fn === routes.workout) { const s = S.sessions.find(x => x.id === current.args[0]), e = s?.entries[+el.dataset.e]; if (e && isCarry(exById(e.exId)) && e.sets[+el.dataset.s]?.sec) el.value = fmtDur(e.sets[+el.dataset.s].sec); }
  if (el.dataset && el.dataset.run === 'durSec' && ui.runEdit) el.value = ui.runEdit.durSec ? fmtDur(ui.runEdit.durSec) : el.value;
});


// ---------- boot ----------
(async function boot() {
  try {
    await recover();
    await load();
    requestPersistence();
    if (CLOUD) { await startLogin(); await startSync(SYNC); }
    // Make Home the bottom of the history stack, so Back always ends on Home and then leaves the app.
    if (!history.state || history.state.d == null) {
      const start = location.hash && location.hash !== '#' ? location.hash : '#/';
      history.replaceState({ d: 0 }, '', '#/');
      if (start !== '#/') history.pushState({ d: 1 }, '', start);
    }
    route();
    if (CLOUD && !locked()) { sayNote(); refreshLogin(); }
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
