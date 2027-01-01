// Training program: builds a weekly program from 7 answers and adapts it to how the user actually trains.
// Pure functions (no DOM) so the release tests can check every rule. Ported from the prototype that was
// checked against every combination of answers (see SPEC.md → Training program).
import { MUSCLE_MAP, mainMuscles } from './muscles.js';
import { classify, equipmentOf } from './seed.js';

// Exercises per session to start with, by sets per exercise (60 min = 7 exercises × 2 sets, or 6 × 3).
export const SLOTS_BY_SETS = { 2: { 45: 5, 60: 7, 75: 8, 90: 10 }, 3: { 45: 4, 60: 6, 75: 7, 90: 8 } };

// Muscles the program tracks and the exercises that train each one directly (first = default, next = variety).
export const NEED = {
  quads: ['Leg Press (Machine)', 'Leg Extension (Machine)', 'Squat (Smith Machine)', 'Goblet Squat', 'Bulgarian Split Squat (Dumbbell)', 'Squat (Machine)', 'Squat (Dumbbell)', 'Reverse Lunge (Dumbbell)', 'Squat (Barbell)', 'Bulgarian Split Squat', 'Squat (Bodyweight)'],
  hams: ['Romanian Deadlift (Dumbbell)', 'Lying Leg Curl (Machine)', 'Romanian Deadlift (Smith Machine)', 'Seated Leg Curl (Machine)', 'Romanian Deadlift (Barbell)', 'Single Leg Romanian Deadlift (Dumbbell)'],
  chest: ['Bench Press (Dumbbell)', 'Chest Press (Machine)', 'Incline Bench Press (Smith Machine)', 'Chest Fly (Cable)', 'Incline Bench Press (Dumbbell)', 'Chest Fly (Machine)', 'Bench Press (Smith Machine)', 'Chest Fly (Dumbbell)', 'Push Up'],
  fdelt: ['Shoulder Press (Dumbbell)', 'Seated Shoulder Press (Machine)', 'Shoulder Press (Smith Machine)', 'Arnold Press (Dumbbell)'],
  lats: ['Lat Pulldown (Cable)', 'Pull Up', 'Chin Up', 'Straight-Arm Pulldown (Cable)', 'Dumbbell Pullover'],
  upperback: ['Seated Cable Row', 'Bent Over Row (Smith Machine)', 'Dumbbell Row', 'Single Arm Cable Row', 'Bent Over Row (Dumbbell)'],
  sdelt: ['Lateral Raise (Cable)', 'Lateral Raise (Dumbbell)'],
  rdelt: ['Face Pull (Cable)', 'Rear Delt Reverse Fly (Machine)', 'Rear Delt Reverse Fly (Dumbbell)'],
  biceps: ['Cable Curl', 'Incline Curl (Dumbbell)', 'Bicep Curl (Dumbbell)', 'Hammer Curl (Dumbbell)'],
  triceps: ['Overhead Triceps Extension (Cable)', 'Triceps Extension (Dumbbell)', 'Triceps Pushdown', 'Skull Crusher (Dumbbell)', 'Bench Dip'],
  glutes: ['Hip Thrust (Smith Machine)', 'Hip Abduction (Machine)', 'Hip Thrust (Dumbbell)', 'Cable Glute Kickback'],
  calves: ['Calf Raise (Smith Machine)', 'Seated Calf Raise (Machine)', 'Standing Calf Raise (Dumbbell)', 'Single Leg Standing Calf Raise'],
  abs: ['Hanging Leg Raise', 'Crunch (Weighted)', 'Cable Woodchopper', 'Dead Bug', 'Lying Leg Raise'],
};
export const TRACKED = Object.keys(NEED);
export const NAME = { chest: 'Chest', fdelt: 'Front delts', sdelt: 'Side delts', rdelt: 'Rear delts', biceps: 'Biceps', triceps: 'Triceps', lats: 'Lats', upperback: 'Upper back', quads: 'Quads', hams: 'Hamstrings', glutes: 'Glutes', calves: 'Calves', abs: 'Core' };
export const PRIORITIES = ['Chest', 'Back', 'Shoulders', 'Arms', 'Quads', 'Hamstrings', 'Glutes', 'Calves', 'Core'];
export const PRIORITY = { Chest: ['chest'], Back: ['lats', 'upperback'], Shoulders: ['sdelt', 'rdelt'], Arms: ['biceps', 'triceps'], Quads: ['quads'], Hamstrings: ['hams'], Glutes: ['glutes'], Calves: ['calves'], Core: ['abs'] };
const SHOW = { quads: 'Quads', hams: 'Hamstrings', chest: 'Chest', fdelt: 'Shoulders', sdelt: 'Shoulders', rdelt: 'Shoulders', lats: 'Back', upperback: 'Back', biceps: 'Arms', triceps: 'Arms', glutes: 'Glutes', calves: 'Calves', abs: 'Core' };
export const BIG = ['chest', 'quads', 'hams', 'glutes', 'lats', 'upperback'];
const SMALL = ['sdelt', 'rdelt', 'biceps', 'triceps', 'calves', 'abs'];
const LEGS = ['quads', 'hams', 'glutes', 'calves'];
// Too few exercises in a week for one per muscle: these go first, in this order (biceps and triceps never).
const DROP = ['calves', 'abs', 'rdelt', 'glutes', 'fdelt', 'sdelt'];
const DROP_NOTE = {
  calves: 'Calves: no calf exercise fits; running trains them.', abs: 'Core: no core exercise fits; squats, hinges and presses brace it.',
  rdelt: 'Rear delts: trained by rows only.', glutes: 'Glutes: trained by squats and hinges only.',
  fdelt: 'No overhead press: front delts work in chest presses.', sdelt: 'Side delts: only from presses.',
};
// Weekly sets per muscle by experience: priority lower–upper, other muscles lower–upper.
export const TARGET = { 'Under 1 year': [10, 12, 6, 8], '1–3 years': [12, 16, 6, 10], 'Over 3 years': [14, 20, 6, 12] };
export const MIN_FOR_PRIORITY = 16; // exercises a week before some muscles can be favoured
export const MIN_WEEK = 8;           // fewest exercises a week (adaptation never goes below)
const ISO = /leg extension|leg curl|fly|straight-arm|pullover|lateral raise|face pull|reverse fly|curl|triceps|pushdown|skull|dip|abduction|kickback|calf|crunch|leg raise|woodchopper|dead bug/i;
export const isIsolation = n => ISO.test(n);

// Splits: day types and which muscles each day type may hold.
const UP = ['chest', 'fdelt', 'lats', 'upperback', 'sdelt', 'rdelt', 'biceps', 'triceps', 'abs'];
const LO = ['quads', 'hams', 'glutes', 'calves', 'abs'];
const DAYTYPE = { F: TRACKED, U: UP, L: LO, P: ['chest', 'fdelt', 'sdelt', 'triceps', 'abs'], Pu: ['lats', 'upperback', 'rdelt', 'biceps', 'abs'], Lg: LO };
const SPLITS = {
  'Full body': d => Array(d).fill('F'),
  'Upper / Lower': d => Array.from({ length: d }, (_, i) => (i % 2 ? 'L' : 'U')),
  'Push / Pull / Legs': d => Array.from({ length: d }, (_, i) => ['P', 'Pu', 'Lg'][i % 3]),
  'Upper / Lower + PPL': () => ['U', 'L', 'P', 'Pu', 'Lg'],
};
export const SPLIT_OPTIONS = { 2: ['Full body'], 3: ['Full body', 'Push / Pull / Legs'], 4: ['Full body', 'Upper / Lower'], 5: ['Full body', 'Upper / Lower + PPL'], 6: ['Upper / Lower', 'Push / Pull / Legs'] };
// The default split is the one that favoured priorities most often in the check of every combination.
export const defaultSplit = days => SPLIT_OPTIONS[days][0];

// Equipment answers → what an exercise needs. Pull-up bar exercises need the bar.
export const EQUIPMENT = [['dumbbell', 'Dumbbells'], ['barbell', 'Barbell'], ['machine', 'Machines'], ['cable', 'Cables'], ['smith', 'Smith machine'], ['bar', 'Pull-up bar'], ['bodyweight', 'Bodyweight']];
export const MACHINES = [['Chest press', ['Chest Press (Machine)']], ['Pec deck / fly', ['Chest Fly (Machine)']], ['Shoulder press', ['Seated Shoulder Press (Machine)']],
  ['Leg press', ['Leg Press (Machine)']], ['Squat machine', ['Squat (Machine)']], ['Leg extension', ['Leg Extension (Machine)']],
  ['Leg curl', ['Lying Leg Curl (Machine)', 'Seated Leg Curl (Machine)']], ['Calf raise', ['Seated Calf Raise (Machine)']],
  ['Hip abduction', ['Hip Abduction (Machine)']], ['Rear delt fly', ['Rear Delt Reverse Fly (Machine)']],
  ['Multi press (chest + shoulder)', ['Chest Press (Machine)', 'Seated Shoulder Press (Machine)']]];
export const MULTI_PRESS = 'Multi press (chest + shoulder)';
// Gear the name does not tell: a dip station stands with the pull-up bar, the other two are machines.
const GEAR = { 'Chest Dip': 'bar', 'Inverted Row': 'bar', 'Back Extension': 'machine', 'Pull Up (Assisted)': 'machine' };
export const equipOf = n => GEAR[n] || (/pull up|chin up|hanging leg raise/i.test(n) ? 'bar' : /pushdown/i.test(n) ? 'cable' : classify(n).kind === 'core' ? classify(n).equipment : equipmentOf(n));
export const EASY = {
  Knees: /lunge|hack squat|split squat|step up|leg extension|sumo|squat \(bodyweight\)/i,
  'Lower back': /deadlift|back extension|bent over row|squat \(barbell\)|squat \(dumbbell\)|goblet/i,
  Shoulders: /(shoulder|overhead) press|arnold|(bench|chest) dip|overhead triceps|skull/i,
  Wrists: /push up|ab wheel|bench dip|skull crusher|barbell/i,
};

const baseName = n => n.replace(/\s*\(.*\)$/, '');

// Which exercises the answers allow: equipment (bodyweight always), machines the gym has, not replaced, not a go-easy movement.
function okFor(a) {
  const have = new Set([...(a.equip || []), 'bodyweight']);
  // A machine exercise is out only when every machine that offers it is unticked (Chest press or Multi press).
  const off = new Set(a.noMachines || []);
  const names = on => MACHINES.filter(([k]) => off.has(k) !== on).flatMap(([, ns]) => ns);
  const ticked = new Set(names(true)), noMach = new Set(names(false).filter(n => !ticked.has(n)));
  const avoid = new Set(a.avoid || []);
  return n => have.has(equipOf(n)) && !noMach.has(n) && !avoid.has(n) && !(a.easy || []).some(k => EASY[k].test(n));
}

/**
 * answers: { goal, exp, days, split, minutes, prio: [], equip: [], noMachines: [labels], cardio, easy: [], avoid: [names] }
 * opts: { sets (2|3), perSession (learned exercises per session), week (cycle number: big-muscle turns and where each
 *         muscle's list of options starts), fresh (equipment types or machine exercises just added in Change answers) }
 * Returns { S, W, sets, sessions: [{ name, items: [{ m, n }] }], vol, notes, prioM }, or { fail }.
 */
export function generate(answers, opts = {}) {
  const g = balanced(answers, opts);
  if (!g.fail || (answers.split || 'Full body') === 'Full body') return g;
  // A split whose days cannot hold every muscle (very short sessions) falls back to Full body and says why.
  const f = balanced({ ...answers, split: 'Full body' }, opts);
  if (!f.fail) f.notes.unshift(`Full body instead of ${answers.split}: ${f.S} exercises a session are too few for that split.`);
  return f;
}

// Direct exercises a week for some muscles, and the sessions that train a muscle directly.
const countOf = (g, ms) => g.sessions.reduce((t, s) => t + s.items.filter(x => ms.includes(x.m)).length, 0);
const sessionsWith = (g, m) => g.sessions.filter(s => s.items.some(x => x.m === m)).length;
// Back keeps up with chest: direct back exercises (lats + upper back) ≥ chest exercises a week, one fewer when Chest is a
// priority and Back is not. Lats go in 2 sessions a week when the split has 2 days that may hold them.
export const backShort = g => countOf(g, ['chest']) - (g.prioM.includes('chest') && !g.prioM.includes('lats') ? 1 : 0) - countOf(g, ['lats', 'upperback']);
export const latsDaysPossible = g => g.sessions.filter(s => DAYTYPE[s.type].includes('lats')).length >= 2;
const balanceOk = g => backShort(g) <= 0 && (!latsDaysPossible(g) || sessionsWith(g, 'lats') >= 2);

// Builds with 0, 1, 2… back exercises placed before the priorities fill the week, until back keeps up with chest.
function balanced(a, opts) {
  let g = build(a, opts);
  for (let k = 1; !g.fail && !balanceOk(g) && k <= 6; k++) {
    const next = build(a, { ...opts, reserveBack: k });
    if (next.fail) break;
    g = next;
  }
  if (g.fail) return g;
  if (backShort(g) > 0) g.notes.push('Back: no room to match chest in this split.');
  else if (latsDaysPossible(g) && sessionsWith(g, 'lats') < 2) g.notes.push('Lats: one session a week only; rows train them too.');
  return g;
}

function build(a, { sets = 2, perSession, week = 0, reserveBack = 0, fresh = [] }) {
  const days = a.days, split = a.split || 'Full body', exp = a.exp || 'Over 3 years';
  const S = perSession || SLOTS_BY_SETS[sets][a.minutes], W = days * S;
  const ok = okFor(a);
  // The pullover trains the chest more than the lats: for lats it is used only when nothing else fits.
  const cands = m => { const l = NEED[m].filter(ok); return m === 'lats' && l.length > 1 ? l.filter(n => n !== 'Dumbbell Pullover') : l; };
  const notes = [];
  let prio = (a.prio || []).slice(0, 2);
  if (prio.length && W < MIN_FOR_PRIORITY) {
    notes.push(`Priorities off: ${days} sessions of ${S} exercises = ${W} a week, enough for every muscle but not to favour some. More time or another day adds them.`);
    prio = [];
  }
  const prioM = prio.flatMap(p => PRIORITY[p]);
  let base = TRACKED.filter(m => { if (cands(m).length) return true; notes.push(`${NAME[m]}: no exercise fits your equipment or go-easy choice.`); return false; });
  for (const m of DROP) {
    if (base.length <= W) break;
    if (base.includes(m)) { base = base.filter(x => x !== m); notes.push(DROP_NOTE[m]); }
  }
  if (base.length > W) return { fail: `base ${base.length} > ${W}` };
  const sessions = SPLITS[split](days).map(type => ({ type, items: [] }));
  const vol = {}, used = {};
  const pick = (m, si) => {
    // Each cycle starts a muscle's options one further along, so every allowed option gets its turn over the cycles.
    const list = cands(m), u = used[m] || 0, k = (u + week) % (list.length || 1), items = sessions[si].items;
    const taken = new Set(items.map(x => baseName(x.n))), again = items.some(x => x.m === m);
    const all = list.map((_, j) => list[(k + j) % list.length]).filter(n => !items.some(x => x.n === n));
    let order = all.filter(n => !taken.has(baseName(n)));
    // Equipment just added: the muscle's first exercise of the week uses it (a leg curl machine replaces the RDL, even
    // though it is an isolation move); later exercises keep the usual mix, so dumbbells still show up.
    if (!u && fresh.length) {
      const isNew = n => fresh.includes(n) || fresh.includes(equipOf(n)), f = order.filter(isNew);
      if (f.length) return f.find(n => !isIsolation(n)) || f[0];
    }
    // A priority muscle with only one movement (side delts: lateral raise) may do it twice with different equipment.
    if (!order.length && prioM.includes(m) && new Set(list.map(baseName)).size === 1) order = all;
    return (again ? order.find(isIsolation) : order.find(n => !isIsolation(n))) || order[0] || null;
  };
  const fits = n => Object.entries(MUSCLE_MAP[n] || {}).every(([mm, w]) => !TRACKED.includes(mm) || (vol[mm] || 0) + sets * w <= 20);
  const add = (m, si) => {
    const n = pick(m, si); if (!n) return false;
    sessions[si].items.push({ m, n }); used[m] = (used[m] || 0) + 1;
    for (const [mm, w] of Object.entries(MUSCLE_MAP[n] || {})) vol[mm] = (vol[mm] || 0) + sets * w;
    return true;
  };
  // Per session: small muscles 1 exercise (2 when a priority, different movements); big muscles 2 on full body days, 3 on split days.
  const capOf = (m, s) => (SMALL.includes(m) ? (prioM.includes(m) ? 2 : 1) : s.type === 'F' ? 2 : 3);
  const dayFor = m => {
    let best = null;
    sessions.forEach((s, i) => {
      if (!DAYTYPE[s.type].includes(m) || s.items.length >= S) return;
      const same = s.items.filter(x => x.m === m).length;
      if (same >= capOf(m, s) || !pick(m, i)) return;
      const score = same * 100 + s.items.length;
      if (!best || score < best.score) best = { i, score };
    });
    return best ? best.i : -1;
  };
  const allowed = m => sessions.filter(s => DAYTYPE[s.type].includes(m)).length;
  for (const m of [...base].sort((x, y) => allowed(x) - allowed(y))) { const d = dayFor(m); if (d < 0 || !add(m, d)) return { fail: `no day for ${m}` }; }
  const [pLo, pHi, oLo, oHi] = TARGET[exp];
  const runsALot = a.cardio === '3–4' || a.cardio === '5+';
  const others = TRACKED.filter(m => !prioM.includes(m) && base.includes(m) && m !== 'fdelt');
  const can = (m, cap) => {
    if (!base.includes(m)) return -1;
    const d = dayFor(m); if (d < 0) return -1;
    const n = pick(m, d);
    return (vol[m] || 0) + sets * ((MUSCLE_MAP[n] || {})[m] || 0) <= cap + 1 && fits(n) ? d : -1;
  };
  const fill = (ms, cap) => {
    for (let guard = 0; guard < 200; guard++) {
      const open = ms.filter(m => can(m, cap) >= 0).sort((x, y) => (vol[x] || 0) - (vol[y] || 0));
      if (!open.length) return;
      add(open[0], can(open[0], cap));
    }
  };
  const extra = {};
  const fillPrio = cap => {
    for (let guard = 0; guard < 100; guard++) {
      let added = false;
      for (const p of prio) {
        for (const m of [...PRIORITY[p]].sort((x, y) => (extra[x] || 0) - (extra[y] || 0))) {
          const d = can(m, cap);
          if (d >= 0) { add(m, d); extra[m] = (extra[m] || 0) + 1; added = true; break; }
        }
      }
      if (!added) return;
    }
  };
  // Priorities first. Big muscles that are not a priority aim for 4 sets a week: when the week is tight they take
  // turns (one gets its 2nd exercise this week, the next one next week); when there is room, all do.
  const bigs = BIG.filter(m => !prioM.includes(m) && base.includes(m));
  const short = bigs.filter(m => (vol[m] || 0) < 4);
  if (short.length) { const m = short[week % short.length]; const d = can(m, 4 + sets); if (d >= 0) add(m, d); }
  // Back before the priorities (see balanced): lats first, so they land in a 2nd session, then upper back, in turn.
  const backM = ['lats', 'upperback'].filter(m => base.includes(m));
  for (let r = 0; r < reserveBack && backM.length; r++) {
    const m = backM[r % backM.length], d = can(m, 19);
    if (d < 0) break;
    add(m, d);
  }
  fillPrio(pLo); fill(bigs, 4 + sets - 1); fill(others, oLo); fillPrio(pHi);
  fill(runsALot ? others.filter(m => !LEGS.includes(m)) : others, oHi); // running 3+ times a week: legs stay at the lower amount
  // Priority muscles should get more than the same program without priorities; say so when there is no room.
  if (prioM.length) {
    const b = build({ ...a, prio: [] }, { sets, perSession, week, fresh });
    for (const m of prioM) if ((vol[m] || 0) <= (b.vol?.[m] || 0)) notes.push(`${NAME[m]}: no room for extra sets${split === 'Full body' ? '' : ' in this split'}.`);
  }
  // Order: priority compounds → compounds → priority isolation → isolation → core and calves. Name each day.
  const usedNames = new Set();
  for (const s of sessions) {
    sortItems(s.items, prioM);
    const main = [...new Set(s.items.filter(x => x.m !== 'abs' && x.m !== 'calves').map(x => SHOW[x.m]))];
    const groups = main.length ? main : [...new Set(s.items.map(x => SHOW[x.m]))];
    let pair = groups.slice(0, 2);
    for (let j = 2; usedNames.has(pair.join(' & ')) && j < groups.length; j++) pair = [groups[0], groups[j]];
    s.name = pair.join(' & '); usedNames.add(s.name);
  }
  return { S, W, sets, sessions, vol, notes, prioM, prio };
}

const rankOf = (x, prioM) => (isIsolation(x.n) ? 2 : 0) - (prioM.includes(x.m) ? 1 : 0) + (x.m === 'abs' || x.m === 'calves' ? 3 : 0);
const sortItems = (items, prioM) => items.sort((x, y) => rankOf(x, prioM) - rankOf(y, prioM)); // stable: equal ranks keep their order

// ---------- cycles: the exercise list is locked for a cycle ----------
// A cycle is 6 weeks: 5 training weeks and the deload week. The list is built at the start of a cycle (or by Change answers)
// and then kept, so every exercise keeps its own progress history. Rule updates take effect from the next cycle.
export const CYCLE_WEEKS = 6;
export const cycleOf = week => Math.floor(week / CYCLE_WEEKS);
const copy = g => JSON.parse(JSON.stringify(g));

// Exercises per session changed by the weekly trend: only the end of each session changes, the rest of the list stays.
// next = the program built with the new number of exercises (same answers, same cycle), used to choose what to add.
export function paceLock(g, next) {
  const out = copy(g);
  const weekCount = m => out.sessions.reduce((t, s) => t + s.items.filter(x => x.m === m).length, 0);
  out.sessions.forEach((s, i) => {
    while (s.items.length > next.S) {
      // Drop from the end; keep biceps and triceps when it is their only exercise of the week.
      let j = s.items.length - 1;
      while (j > 0 && ['biceps', 'triceps'].includes(s.items[j].m) && weekCount(s.items[j].m) <= 1) j--;
      s.items.splice(j, 1);
    }
    if (s.items.length < next.S) {
      const names = new Set(s.items.map(x => x.n)), bases = new Set(s.items.map(x => baseName(x.n)));
      // From the same day of the new build first, then from its other days (what fits this day's type).
      const fitsDay = x => !names.has(x.n) && !bases.has(baseName(x.n)) && DAYTYPE[s.type || 'F'].includes(x.m) && !(SMALL.includes(x.m) && s.items.some(y => y.m === x.m) && !(out.prioM || []).includes(x.m));
      const pool = [...(next.sessions[i]?.items || []), ...next.sessions.flatMap((t, k) => (k === i ? [] : t.items))];
      const add = pool.filter(fitsDay).sort((x, y) => weekCount(x.m) - weekCount(y.m));
      for (const x of add) {
        if (s.items.length >= next.S) break;
        if (s.items.some(y => y.n === x.n || baseName(y.n) === baseName(x.n))) continue;
        s.items.push({ ...x });
      }
      if (!s.own) sortItems(s.items, out.prioM || []); // own = put in your own order with Up and Down
    }
  });
  out.S = next.S; out.W = out.sessions.length * next.S;
  return out;
}

// One exercise replaced (or no longer allowed): the next allowed option for the same muscle takes its place in every
// session that had it; the rest of the list stays. Returns { g, gone } (gone = no option left, the item is removed).
// choice: the exercise the person picked. It is used wherever that session does not already have it.
export function replaceInLock(g, answers, name, choice = null) {
  const out = copy(g), ok = okFor(answers);
  let gone = false;
  for (const s of out.sessions) {
    const i = s.items.findIndex(x => x.n === name);
    if (i < 0) continue;
    const { m } = s.items[i];
    const names = new Set(s.items.map(x => x.n)), bases = new Set(s.items.filter((_, j) => j !== i).map(x => baseName(x.n)));
    const opts = NEED[m].filter(n => ok(n) && !names.has(n) && !bases.has(baseName(n)));
    const n = choice && !names.has(choice) ? choice : opts.find(o => isIsolation(o) === isIsolation(name)) || opts[0];
    if (n) s.items[i] = { m, n }; else { s.items.splice(i, 1); gone = true; }
  }
  return { g: out, gone };
}

// One exercise left out of every session that had it. A session never ends up empty: then nothing changes (null).
export function removeFromLock(g, name) {
  const out = copy(g);
  for (const s of out.sessions) s.items = s.items.filter(x => x.n !== name);
  return out.sessions.every(s => s.items.length) ? out : null;
}
// One step up or down in its own session.
export function moveInLock(g, day, name, d) {
  const out = copy(g), s = out.sessions[day], i = s ? s.items.findIndex(x => x.n === name) : -1, j = i + d;
  if (i < 0 || j < 0 || j >= s.items.length) return g;
  [s.items[i], s.items[j]] = [s.items[j], s.items[i]];
  s.own = true;
  return out;
}

// What can take the place of an exercise: the exercises in the library with the same main muscle, that fit the equipment and
// go-easy answers when there is a program. Exercises replaced before are offered too: choosing one brings it back.
// m: the muscle it stands for in the program, if any. taken: names that are already in the list.
const CORE_M = ['abs', 'obliques'];
export function optionsFor(ex, library, { answers = null, m = null, taken = [] } = {}) {
  const ok = answers ? okFor({ ...answers, avoid: [], equip: EQUIPMENT.map(([k]) => k) }) : () => true, have = new Set([...(answers?.equip || []), 'bodyweight']);
  const gear = e => { const g = equipOf(e.name); return g === 'bar' || GEAR[e.name] ? g : e.equipment || g; };
  const want = new Set(m ? [m] : mainMuscles(ex)), out = new Set([ex.name, ...taken]);
  if ([...want].some(x => CORE_M.includes(x))) CORE_M.forEach(x => want.add(x));
  return library.filter(e => !e.archived && e.kind !== 'mobility' === (ex.kind !== 'mobility') && !out.has(e.name)
    && mainMuscles(e).some(x => want.has(x)) && ok(e.name) && (!answers || have.has(gear(e))));
}

// Get stronger: the first two compound lifts of the program (heaviest movement patterns) use 3–6 reps.
export function strengthLifts(g) {
  const out = [];
  for (const s of g.sessions) for (const x of s.items) if (!isIsolation(x.n) && !out.includes(x.n) && out.length < 2 && ['chest', 'quads', 'hams', 'lats', 'upperback'].includes(x.m)) out.push(x.n);
  return out;
}

// ---------- weeks, today, deload ----------
const dayMs = 864e5;
const isoDay = d => d.slice(0, 10);
export const programWeek = (created, today) => Math.max(0, Math.floor((Date.parse(isoDay(today)) - Date.parse(isoDay(created))) / (7 * dayMs)));
export const isDeloadWeek = week => week % 6 === 5; // every 6th week
export const deloadSets = n => Math.max(1, Math.ceil(n / 2));

// Median working sets per exercise over the last 6 sessions (2 or 3); new users start at 2.
export function setsHabit(sessions, workingSetsOf) {
  const recent = sessions.slice(-6);
  if (recent.length < 4) return 2;
  const counts = recent.flatMap(s => s.entries.map(workingSetsOf).filter(n => n > 0)).sort((x, y) => x - y);
  if (!counts.length) return 2;
  const mid = counts.length / 2, med = counts.length % 2 ? counts[Math.floor(mid)] : (counts[mid - 1] + counts[mid]) / 2;
  return med >= 2.5 ? 3 : 2;
}

/**
 * Adapts exercises per session from the trend of the last 4 program sessions (planned vs done).
 * Down by 1 when 3 of 4 were not completed; up by 1 when all 4 were completed within the chosen time.
 * At most one change a week, and only judged on sessions done since the last change.
 * sessions: done program sessions (not free, not deload), oldest first: { start, end, planned: n, done: n }.
 * Returns { perSession, change } (change = null when nothing changes).
 */
export function adaptPace({ perSession, minutes, days, lastChange }, sessions, today) {
  const since = lastChange ? (Date.parse(isoDay(today)) - Date.parse(isoDay(lastChange))) / dayMs : Infinity;
  const fresh = sessions.filter(s => !lastChange || isoDay(s.start) >= isoDay(lastChange)).slice(-4);
  if (since < 7 || fresh.length < 4) return { perSession, change: null };
  const floor = Math.max(3, Math.ceil(MIN_WEEK / days));
  const incomplete = fresh.filter(s => s.done < s.planned).length;
  const onTime = fresh.every(s => s.end && (Date.parse(s.end) - Date.parse(s.start)) / 6e4 <= minutes);
  if (incomplete >= 3 && perSession > floor) {
    return { perSession: perSession - 1, change: { from: perSession, to: perSession - 1, text: `${perSession - 1} exercises a session from now: the last sessions often ended before the full list.` } };
  }
  if (incomplete === 0 && onTime && perSession < 10) {
    return { perSession: perSession + 1, change: { from: perSession, to: perSession + 1, text: `${perSession + 1} exercises a session from now: you finished every session within ${minutes} min.` } };
  }
  return { perSession, change: null };
}

// Exercises planned but not done in the last 2 program sessions that planned them.
export function skippedTwice(sessions) {
  const seen = {};
  for (const s of sessions) for (const n of s.plannedNames || []) (seen[n] ||= []).push((s.doneNames || []).includes(n));
  return Object.entries(seen).filter(([, a]) => a.length >= 2 && !a.at(-1) && !a.at(-2)).map(([n]) => n);
}

// The program day to do next: the one after the last finished program day.
export const nextDay = (program, count) => (program.next ?? 0) % count;
