// Release tests for Lift Run Journey. Run before every pull request:  node tests/run.mjs
// Needs Node 22.13+ and Playwright with Chromium (see tests/README.md). Uses only fake data (tests/fixtures.mjs).
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sampleHevyCsv, cardioHevyCsv, OFFSHORE_PERIOD } from './fixtures.mjs';
import { convertHevy } from '../js/hevy.js';
import { recommend, workingSets, entryBest, heaviestSet, setsLine, sessionVerdict, pbSets, runVerdict, targetHits } from '../js/recommend.js';
import { classify, STARTER, ADDED_V24, ADDED_V213, ADDED_V30, ADDED_V44, ADDED_V57 } from '../js/seed.js';
import { searchExercises, typoDistance } from '../js/search.js';
import { musclesOf, mainMuscles, MUSCLE_NAMES, MUSCLE_MAP } from '../js/muscles.js';
import * as PG from '../js/program.js';
import { parseDur, fmtDur, parseRest } from '../js/util.js';
import { muscleVolume, muscleFigure, SHADES } from '../js/muscles.js';
import { niceAxis } from '../js/charts.js';
import { overview, compareFrom, periods, whereLabel } from '../js/overview.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
function loadPlaywright() {
  try { return require('playwright'); } catch { /* fall back to a global install */ }
  const g = execSync('npm root -g').toString().trim();
  return require(path.join(g, 'playwright'));
}

// ---------- tiny test harness ----------
let failed = 0, passed = 0;
const check = (name, ok, detail = '') => {
  if (ok) { passed++; console.log(`  ✓ ${name}`); } else { failed++; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
};
const section = t => console.log(`\n${t}`);

// ---------- 1. logic (no browser) ----------
function unitTests() {
  section('Recommendations');
  const ex = n => classify(n);
  const sess = (e, sets, loc = 'Offshore', sleep = null) => ({ id: 's' + Math.random(), start: '2026-11-15T06:40', location: loc, sleep, status: 'done', entries: [{ exId: e.id, order: 0, sets }] });
  const ctx = (loc, sleep = null, position = 0) => ({ location: loc, sleep, start: '2026-11-18T06:40', position });
  const bench = ex('Bench Press (Dumbbell)');
  let r = recommend(bench, ctx('Offshore'), { sessions: [sess(bench, [{ w: 16, r: 12 }, { w: 16, r: 10, rir: 1 }])] });
  { // v5.6.1: a set ticked with nothing typed (no reps) stopped the whole Plan page (owner, 31 Dec 2026)
    const shapes = [[{ doneAt: 1, drop: [] }], [{ w: 40 }], [{ w: 40, r: 0 }], [{ sec: 60 }], [{ w: 40, m: 30 }], [{ w: '', r: '' }]], fine = [{ w: 16, r: 10 }, { w: 16, r: 9 }];
    const at = (ses, n) => ({ ...ses, start: `2026-03-${n}T06:00` }), bad = [];
    for (const x of [bench, { ...bench, format: 'r', step: 0 }, { ...bench, unilateral: true }]) for (const sets of shapes) {
      const alone = recommend(x, ctx('Gym'), { sessions: [at(sess(x, sets), 10)] }), before = recommend(x, ctx('Offshore'), { sessions: [at(sess(x, fine), 10), at(sess(x, sets), 12)] }), only = recommend(x, ctx('Offshore'), { sessions: [at(sess(x, fine), 10)] });
      if (alone.kind !== 'none' || JSON.stringify(before) !== JSON.stringify(only)) bad.push(JSON.stringify([x.format, sets, alone.kind, before.repsBySet]));
    }
    check('sets without reps: no target from them, the last real session counts', !bad.length, bad.join(' '));
  }
  check('per-set targets: 12,10 RIR1 → 12,11 @16', r.weight === 16 && r.repsBySet.join() === '12,11', JSON.stringify(r.repsBySet));
  r = recommend(bench, ctx('Offshore'), { sessions: [sess(bench, [{ w: 16, r: 9 }, { w: 16, r: 8, rir: 3 }])] });
  check('RIR 3+ → +2 reps', r.repsBySet.join() === '11,10', JSON.stringify(r.repsBySet));
  r = recommend(bench, ctx('Offshore'), { sessions: [sess(bench, [{ w: 16, r: 7 }, { w: 16, r: 6, rir: 0 }])] });
  check('below range once (2 short) → same weight, +1 rep on the short sets', r.weight === 16 && r.repsBySet.join() === '8,7' && r.reasons.some(x => /below 8 once/.test(x)), `${r.weight} ${r.repsBySet}`);
  const sessAt = (e, sets, day) => ({ ...sess(e, sets), start: `2026-11-${day}T06:40` });
  r = recommend(bench, ctx('Offshore'), { sessions: [sessAt(bench, [{ w: 16, r: 8 }, { w: 16, r: 7 }], 12), sessAt(bench, [{ w: 16, r: 7 }, { w: 16, r: 6 }], 15)] });
  check('below range two sessions in a row → one step lighter (no reps-in-tank needed)', r.weight === 14.5 && r.reasons.some(x => /two sessions in a row/.test(x)), `${r.weight} ${r.reasons}`);
  r = recommend(bench, ctx('Offshore'), { sessions: [sess(bench, [{ w: 16, r: 6 }, { w: 16, r: 5 }])] });
  check('far below range (3+ reps short) → lighter after one session, reps-in-tank empty', r.weight === 14.5 && r.reasons.some(x => /far below/.test(x)), `${r.weight} ${r.reasons}`);
  r = recommend(bench, ctx('Offshore'), { sessions: [sessAt(bench, [{ w: 16, r: 7 }, { w: 16, r: 7 }], 12), sessAt(bench, [{ w: 16, r: 9 }, { w: 16, r: 8 }], 15)] });
  check('back inside the range after a miss → no drop', r.weight === 16, String(r.weight));
  const gob = ex('Goblet Squat');
  r = recommend(gob, ctx('Offshore'), { sessions: [sess(gob, [{ w: 20, r: 11 }, { w: 20, r: 11, rir: 3 }])] });
  check('goblet squat is per dumbbell, RIR 3+ near top → +1.5 kg', gob.load === 'single' && r.weight === 21.5, `${gob.load} ${r.weight}`);
  const cc = ex('Concentration Curl');
  r = recommend(cc, ctx('Offshore'), { sessions: [sess(cc, [{ w: 13.5, rR: 9, rL: 8 }, { w: 13.5, rR: 10, rL: 8, rir: 0 }])] });
  check('unilateral uses weaker side, RIR 0 → hold', r.weight === 13.5 && r.repsBySet.join() === '8,8', JSON.stringify(r.repsBySet));
  r = recommend(bench, ctx('Offshore', 4), { sessions: [sess(bench, [{ w: 16, r: 12 }, { w: 16, r: 10, rir: 1 }], 'Offshore', 7)] });
  check('offshore: sleep is ignored', r.repsBySet.join() === '12,11', JSON.stringify(r.repsBySet));
  r = recommend(bench, ctx('Home', 4), { sessions: [sess(bench, [{ w: 16, r: 12 }, { w: 16, r: 10, rir: 1 }], 'Home', 7)] });
  check('home: low sleep → −1 rep', r.repsBySet.join() === '11,10', JSON.stringify(r.repsBySet));
  r = recommend(bench, ctx('Offshore', null, 4), { sessions: [sess(bench, [{ w: 16, r: 12 }, { w: 16, r: 10, rir: 1 }])] });
  check('later in the session than usual → −1 rep', r.repsBySet.join() === '11,10', JSON.stringify(r.repsBySet));

  section('Gym weight steps (machines/cables 5 kg, Smith 10 kg)');
  const cls = n => { const c = classify(n); return `${c.group}/${c.equipment}/${c.step}`; };
  check('"Bench Press (Smith Machine)" → chest, smith, 10 kg', cls('Bench Press (Smith Machine)') === 'chest/smith/10', cls('Bench Press (Smith Machine)'));
  check('a name with "Machine" is not read as back ("ma-chin-e")', cls('Pec Deck Machine') === 'chest/machine/5' && cls('Chin Up').startsWith('back'), cls('Pec Deck Machine'));
  check('machines and cables: 5 kg; dumbbells stay 1.5 kg', cls('Chest Press (Machine)') === 'chest/machine/5' && cls('Seated Cable Row') === 'back/cable/5' && cls('Bench Press (Dumbbell)') === 'chest/dumbbell/1.5');
  const rowC = { ...ex('Seated Cable Row'), id: 'rowc' };
  r = recommend(rowC, ctx('Gym'), { sessions: [sess(rowC, [{ w: 35, r: 12 }, { w: 35, r: 12, rir: 2 }], 'Gym')] });
  check('cable 35 kg, all 12 reps → 40 kg (not 37.5)', r.weight === 40, String(r.weight));
  r = recommend(rowC, ctx('Gym'), { sessions: [sess(rowC, [{ w: 40, r: 10 }, { w: 40, r: 9, rir: 1 }], 'Gym')] });
  check('after lifting 40 kg → next stays 40 kg', r.weight === 40, String(r.weight));
  r = recommend(rowC, ctx('Gym'), { sessions: [sess(rowC, [{ w: 37.5, r: 12 }, { w: 37.5, r: 12, rir: 2 }], 'Gym')] });
  check('odd old weight 37.5 → up to 40', r.weight === 40, String(r.weight));
  r = recommend(rowC, ctx('Gym'), { sessions: [sess(rowC, [{ w: 37.5, r: 6 }, { w: 37.5, r: 5, rir: 0 }], 'Gym')] });
  check('odd old weight 37.5, failure → down to 35', r.weight === 35, String(r.weight));
  const smith = { ...ex('Bench Press (Smith Machine)'), id: 'smith' };
  r = recommend(smith, ctx('Gym'), { sessions: [sess(smith, [{ w: 10, r: 12 }, { w: 10, r: 12, rir: 2 }], 'Gym')] });
  check('Smith 10 kg plates, all 12 reps → 20 kg', r.weight === 20, String(r.weight));
  r = recommend(rowC, ctx('Home', 4, 3), { sessions: [sess(rowC, [{ w: 40, r: 6 }, { w: 40, r: 6, rir: 1 }], 'Home', 7)] });
  check('big step + low sleep (reps far below range) → fewer reps, weight stays 40', r.weight === 40 && r.reasons.some(x => /Big weight step/.test(x)), `${r.weight} ${r.repsBySet}`);
  r = recommend(bench, ctx('Offshore'), { sessions: [sess(bench, [{ w: 16, r: 12 }, { w: 16, r: 12, rir: 2 }])] });
  check('dumbbell still +1.5 kg (16 → 17.5)', r.weight === 17.5, String(r.weight));
  const libN = new Set([...STARTER, ...ADDED_V24]);
  check('10 Smith machine exercises in the library, each with a muscle map', ADDED_V213.length === 10 && ADDED_V213.every(n => libN.has(n) && musclesOf({ name: n, kind: 'lift' })), ADDED_V213.filter(n => !musclesOf({ name: n, kind: 'lift' })).join(','));

  section('Progress: actual weight');
  const press = ex('Chest Press (Machine)');
  const mixed = { sets: [{ w: 50, r: 12 }, { w: 52.5, r: 6 }] };
  check('Weight = heaviest lifted (52.5), not the best-1RM set (50)', heaviestSet(mixed, press).w === 52.5 && entryBest(mixed, press).w === 50, JSON.stringify(heaviestSet(mixed, press)));
  check('same weight: the set with more reps counts', heaviestSet({ sets: [{ w: 40, r: 8 }, { w: 40, r: 10 }] }, press).r === 10);
  check('recent line groups by weight', setsLine({ sets: [{ w: 47.5, r: 10 }, { w: 47.5, r: 10 }, { w: 45, r: 11 }] }, press) === '47.5 kg × 10, 10 · 45 kg × 11', setsLine({ sets: [{ w: 47.5, r: 10 }, { w: 47.5, r: 10 }, { w: 45, r: 11 }] }, press));
  check('recent line shows right/left', setsLine({ sets: [{ w: 12, rR: 10, rL: 9 }, { w: 12, rR: 9, rL: 9 }] }, cc) === '12 kg × R10/L9, R9/L9', setsLine({ sets: [{ w: 12, rR: 10, rL: 9 }, { w: 12, rR: 9, rL: 9 }] }, cc));
  check('bodyweight sets: reps only, no 0 kg', heaviestSet({ sets: [{ w: 0, r: 10 }] }, press) === null && setsLine({ sets: [{ r: 10 }, { r: 8 }] }, press) === '10, 8 reps');

  section('Body map');
  for (const view of ['front', 'back']) {
    const svg = muscleFigure({ lats: 12, chest: 12 }, view, [3, 6, 9]), lit = view === 'back' ? 'Lats' : 'Chest';
    const names = [...svg.matchAll(/<text [^>]*class="mn( zero)?"[^>]*>([^<]+)</g)].map(m => [m[2], !m[1]]);
    check(`${view}: only the trained muscle is bright, on both halves of the body`, (svg.match(new RegExp(`fill="${SHADES[4]}"`, 'g')) || []).length === 2, String((svg.match(new RegExp(`fill="${SHADES[4]}"`, 'g')) || []).length));
    check(`${view}: names of trained muscles are bright, the rest dim`, names.length >= 9 && names.every(([n, on]) => on === (n === lit)), JSON.stringify(names));
  }
  const drawn = new Set(['front', 'back'].flatMap(v => [...muscleFigure(Object.fromEntries(Object.keys(MUSCLE_NAMES).map(m => [m, 1])), v, [1, 2, 3]).matchAll(/class="mn"[^>]*>([^<]+)</g)].map(m => m[1])));
  check('every muscle in the table can be read on one of the two sides', Object.values(MUSCLE_NAMES).every(n => drawn.has(n)), Object.values(MUSCLE_NAMES).filter(n => !drawn.has(n)).join());

  section('Line after Finish');
  const exs = { [press.id]: press, [cc.id]: cc };
  const day = (id, start, sets, target) => ({ id, start, status: 'done', location: 'Gym', entries: [{ exId: press.id, sets, target }] });
  const old = day('a', '2026-11-01T07:00', [{ w: 50, r: 10 }, { w: 50, r: 9 }]);
  const tgt = { kind: 'rec', weight: 50, reps: 10, repsBySet: [10, 10], sets: 2 };
  let v = sessionVerdict(day('b', '2026-11-08T07:00', [{ w: 52.5, r: 8 }, { w: 50, r: 10 }]), [old], id => exs[id]);
  check('heavier than before → "You beat it today." with the new best', v.title === 'You beat it today.' && v.best.w === 52.5 && v.best.r === 8, JSON.stringify(v));
  v = sessionVerdict(day('b', '2026-11-08T07:00', [{ w: 50, r: 11 }, { w: 50, r: 9 }]), [old], id => exs[id]);
  check('more reps at the same top weight → beat it', v.kind === 'best' && v.best.r === 11, JSON.stringify(v));
  v = sessionVerdict(day('b', '2026-11-08T07:00', [{ w: 50, r: 10 }, { w: 50, r: 10 }], tgt), [old], id => exs[id]);
  check('all targets hit, no new best → "You nailed it."', v.title === 'You nailed it.', JSON.stringify(v));
  v = sessionVerdict(day('b', '2026-11-08T07:00', [{ w: 50, r: 8 }, { w: 50, r: 7 }], tgt), [old], id => exs[id]);
  check('targets missed → still positive "Done. Every session counts."', v.title === 'Done. Every session counts.', JSON.stringify(v));
  v = sessionVerdict(day('b', '2026-11-08T07:00', [{ w: 30, r: 10 }]), [], id => exs[id]);
  check('first time doing an exercise is not called a new best', v.kind === 'done', JSON.stringify(v));

  section('Personal bests');
  const rec = { w: 50, r: 10 };
  check('PB: heavier, or more reps at the same weight', pbSets([{ w: 50, r: 10 }, { w: 50, r: 11 }, { w: 52.5, r: 6 }], press, rec).join() === '1,2');
  check('PB: a set equal to the new best is not a second PB', pbSets([{ w: 55, r: 8 }, { w: 55, r: 8 }], press, rec).join() === '0');
  check('PB: left/right uses the weaker side', pbSets([{ w: 12, rR: 12, rL: 9 }], cc, { w: 12, r: 9 }).length === 0 && pbSets([{ w: 12, rR: 11, rL: 10 }], cc, { w: 12, r: 9 }).join() === '0');
  check('PB: no earlier record → no PB', pbSets([{ w: 80, r: 5 }], press, null).length === 0);
  v = sessionVerdict(day('b', '2026-11-08T07:00', [{ w: 52.5, r: 8 }, { w: 50, r: 10 }]), [old], id => exs[id]);
  check('PB card lists the new best and the old record', v.bests.length === 1 && v.bests[0].prev.w === 50 && v.bests[0].prev.r === 10 && v.bests[0].prev.date === '2026-11-01T07:00', JSON.stringify(v.bests.map(b => b.prev)));

  section('Chart axis: round numbers');
  check('13.5–17.5 kg → 12, 14, 16, 18 (at most 4 steps)', niceAxis(13.5, 17.5).ticks.join() === '12,14,16,18', niceAxis(13.5, 17.5).ticks.join());
  check('with 5 steps allowed → 13, 14 … 18', niceAxis(13.5, 17.5, undefined, 5).ticks.join() === '13,14,15,16,17,18', niceAxis(13.5, 17.5, undefined, 5).ticks.join());
  check('one value (9 kg) → 8, 9, 10', niceAxis(9, 9).ticks.join() === '8,9,10');
  check('bars start at 0 with round steps', niceAxis(0, 33).ticks.join() === '0,10,20,30,40', niceAxis(0, 33).ticks.join());
  check('every tick is a whole number', [[13.2, 17.8], [0.5, 1.1], [62.3, 71.9], [-14, 9], [40, 160]].every(([a, b]) => niceAxis(a, b).ticks.every(Number.isInteger)));
  check('pace axis steps of 15/30 s (6:57–7:43 → 6:45 … 7:45)', niceAxis(417, 463, [5, 10, 15, 30, 60, 120]).ticks.join() === '405,420,435,450,465', niceAxis(417, 463, [5, 10, 15, 30, 60, 120]).ticks.join());

  section('Exercise search');
  const lib = [...new Set([...STARTER, ...ADDED_V24])].map(n => ({ ...classify(n), id: n }));
  const mm = x => Object.entries(musclesOf(x) || {}).filter(([, v]) => v >= 0.5).map(([k]) => MUSCLE_NAMES[k]);
  const find = q => { const r = searchExercises(lib, q, mm); return { m: r.matches.map(x => x.name), s: r.suggestions.map(x => x.ex.name), why: r.suggestions.map(x => x.why) }; };
  let f = find('bencg press');
  check('typo "bencg press" → Did you mean Bench Press', f.m.length === 0 && f.s.slice(0, 2).includes('Bench Press (Dumbbell)') && f.s.slice(0, 2).includes('Bench Press (Barbell)'), JSON.stringify(f));
  f = find('hamstring curl');
  check('"hamstring curl" → Nordic, Lying and Seated Leg Curl, not RDL', ['Nordic Hamstring Curl', 'Lying Leg Curl (Machine)', 'Seated Leg Curl (Machine)'].every(n => f.m.includes(n)) && !f.m.concat(f.s).some(n => /Romanian/.test(n)), JSON.stringify(f));
  f = find('rdl');
  check('"rdl" → Romanian Deadlift as a normal result', f.m.includes('Romanian Deadlift (Dumbbell)') && f.s.length === 0, JSON.stringify(f));
  f = find('db bench');
  check('"db" = dumbbell', f.m.includes('Bench Press (Dumbbell)'), JSON.stringify(f));
  f = find('face pull');
  check('plain name search unchanged ("face pull" → Face Pull only)', f.m.join() === 'Face Pull (Cable)' && f.s.length === 0, JSON.stringify(f));
  f = find('deadlfit');
  check('swapped letters count as one typo ("deadlfit")', typoDistance('deadlfit', 'deadlift') === 1 && f.s.some(n => /Deadlift/.test(n)), JSON.stringify(f));
  f = find('rwo');
  check('short words need an exact match (no wild guesses for "rwo")', f.s.length === 0, JSON.stringify(f));

  section('Rest and runs');
  check('typed rest: "230" = 2:30, "3" = 3 min, "90" = 90 s', parseRest('230') === 150 && parseRest('3') === 180 && parseRest('90') === 90 && parseRest('2:30') === 150);
  const run = (id, date, km, min, type = 'Easy') => ({ id, date, distKm: km, durSec: min * 60, type });
  const past = [run('a', '2026-10-05T07:00', 21.1, 150, 'Race'), run('b', '2026-11-02T07:00', 8, 60), run('c', '2026-11-10T07:00', 6, 42)];
  check('farther than ever → "Your longest run yet."', runVerdict(run('n', '2026-11-20T07:00', 22, 170), past).title === 'Your longest run yet.');
  check('fastest outdoor pace (≥5 km) → "Your fastest pace yet."', runVerdict(run('n', '2026-11-20T07:00', 5, 33), past).title === 'Your fastest pace yet.');
  check('treadmill never sets the pace record', runVerdict(run('n', '2026-11-20T07:00', 5, 30, 'Treadmill'), past).kind !== 'fastest');
  check('farther than this month → "Your longest run this month." (treadmill counts)', runVerdict(run('n', '2026-11-20T07:00', 9, 80, 'Treadmill'), past).title === 'Your longest run this month.');
  check('first run of a month is not "longest this month"', runVerdict(run('n', '2026-12-01T07:00', 3, 30), past).title === 'Every step matters.');
  check('otherwise → "Every step matters."', runVerdict(run('n', '2026-11-20T07:00', 4, 40), past).title === 'Every step matters.');

  section('Overview: numbers match the data (hand-checked)');
  {
    const X = { bench: { ...classify('Bench Press (Dumbbell)'), id: 'bench' }, rdl: { ...classify('Romanian Deadlift (Dumbbell)'), id: 'rdl' },
      plank: { ...classify('Plank'), id: 'plank' }, bridge: { ...classify('Single Leg Glute Bridge'), id: 'bridge' },
      crunch: { ...classify('Crunch'), id: 'crunch' }, knees: { ...classify('High Knees'), id: 'knees' } };
    const S = (id, start, end, location, entries, status = 'done') => ({ id, start, end, location, status, entries: entries.map(([exId, sets]) => ({ exId, sets })) });
    const n = (k, set) => Array.from({ length: k }, () => ({ ...set }));
    const sessions = [
      S('s1', '2026-11-28T07:00', '2026-11-28T08:00', 'Home', [['bench', n(3, { w: 16, r: 10 })], ['plank', n(2, { sec: 60 })], ['knees', n(2, { r: 20 })]]),
      S('s2', '2026-11-10T07:00', '2026-11-10T07:45', 'Offshore', [['rdl', n(2, { w: 20, r: 10 })], ['bridge', n(2, { rR: 30, rL: 30 })], ['crunch', n(3, { r: 15 })]]),
      S('s3', '2026-10-30T07:00', null, 'Gym', [['bench', n(1, { w: 16, r: 8 })]]),
      S('s4', '2026-10-29T07:00', '2026-10-29T08:30', 'Gym', [['bench', n(2, { w: 16, r: 9 })]]),
      S('s5', '2026-09-30T06:00', '2026-09-30T06:30', 'Home', [['rdl', n(1, { w: 18, r: 10 })]]),
      S('s6', '2026-09-29T06:00', '2026-09-29T07:00', 'Home', [['bench', n(5, { w: 14, r: 10 })]]),
      S('s7', '2026-11-20T06:00', null, 'Home', [['bench', n(4, { w: 16, r: 10 })]], 'active'),
    ];
    const runs = [
      { id: 'r1', date: '2026-11-27T06:00', type: 'Easy', distKm: 6, durSec: 2880, location: 'Home' },
      { id: 'r2', date: '2026-11-15T06:00', type: 'Easy', distKm: 4, durSec: 1800, location: 'Offshore' },
      { id: 'r3', date: '2026-11-01T06:00', type: 'Tempo', distKm: 5, durSec: 1500, location: 'Offshore' },
      { id: 'r4', date: '2026-10-20T06:00', type: 'Easy', distKm: 5, durSec: 2500, location: 'Home' },
      { id: 'r5', date: '2026-11-29T06:00', type: 'Easy', distKm: 9, durSec: 3000, location: 'Home' },
    ];
    const o = overview(sessions, runs, id => X[id], '2026-11-28', 30);
    check('1 month = 30 Oct–28 Nov vs 30 Sep–29 Oct (both ends included)', JSON.stringify(periods('2026-11-28', 30)) === JSON.stringify({ cur: ['2026-10-30', '2026-11-28'], prev: ['2026-09-30', '2026-10-29'] }), JSON.stringify(periods('2026-11-28', 30)));
    check('sessions: 3 now (active session ignored), 2 before', o.cur.sessions === 3 && o.prev.sessions === 2, `${o.cur.sessions}/${o.prev.sessions}`);
    check('working sets = lifts only, like Home: 6 now, 3 before', o.cur.liftSets === 6 && o.prev.liftSets === 3, `${o.cur.liftSets}/${o.prev.liftSets}`);
    check('time: 1h 45m now (session without end skipped), 2h before', o.cur.timeSec === 6300 && o.prev.timeSec === 7200, `${o.cur.timeSec}/${o.prev.timeSec}`);
    check('muscle groups now: Chest 4, Legs 4 (RDL + glute bridge), Core 5 (plank + crunch); high knees not counted', o.cur.groups.Chest === 4 && o.cur.groups.Legs === 4 && o.cur.groups.Core === 5 && o.cur.groups.Back === 0 && o.cur.groups.Arms === 0 && o.cur.groups.Shoulders === 0, JSON.stringify(o.cur.groups));
    check('muscle groups before: Chest 2, Legs 1', o.prev.groups.Chest === 2 && o.prev.groups.Legs === 1, JSON.stringify(o.prev.groups));
    check('runs: 3 now (future run ignored), 15 km; 1 before, 5 km', o.cur.runs === 3 && o.cur.km === 15 && o.prev.runs === 1 && o.prev.km === 5, JSON.stringify([o.cur.runs, o.cur.km, o.prev.runs, o.prev.km]));
    check('easy pace = easy time ÷ easy km: 7:48 now, 8:20 before (tempo left out)', o.cur.easyPace === 468 && o.prev.easyPace === 500, `${o.cur.easyPace}/${o.prev.easyPace}`);
    check('where: now Home 2 · Gym 1 · Offshore 3, before Home 2 · Gym 1', JSON.stringify(o.cur.loc) === JSON.stringify({ Home: 2, Gym: 1, Offshore: 3 }) && JSON.stringify(o.prev.loc) === JSON.stringify({ Home: 2, Gym: 1, Offshore: 0 }), JSON.stringify([o.cur.loc, o.prev.loc]));
    check('where labels: "Offshore and Home", "Mostly Home", "All Gym", "No training"', whereLabel(o.cur.loc) === 'Offshore and Home' && whereLabel(o.prev.loc) === 'Mostly Home' && whereLabel({ Home: 0, Gym: 3, Offshore: 0 }) === 'All Gym' && whereLabel({ Home: 0, Gym: 0, Offshore: 0 }) === 'No training');
    const o3 = overview(sessions, runs, id => X[id], '2026-11-28', 90);
    check('3 months: 31 Aug–28 Nov, includes the older sessions', o3.windows.cur[0] === '2026-08-31' && o3.cur.sessions === 6 && o3.cur.liftSets === 14, `${o3.windows.cur} ${o3.cur.sessions} ${o3.cur.liftSets}`);
    // New here: compare only from the day the period before is complete (first day logged = day 1 of 60 or 180).
    const one = [S('n1', '2026-10-01T07:00', '2026-10-01T08:00', 'Home', [])], later = [{ id: 'r', date: '2026-10-05T06:00', distKm: 5, durSec: 1500 }];
    check('first comparison: day 60 for 1 month, day 180 for 3 months', compareFrom(one, later, [], 30) === '2026-11-29' && compareFrom(one, later, [], 90) === '2027-03-29', `${compareFrom(one, later, [], 30)} ${compareFrom(one, later, [], 90)}`);
    check('that day is the first on which the period before starts on or after the first day logged', periods('2026-11-29', 30).prev[0] === '2026-10-01' && periods('2027-03-29', 90).prev[0] === '2026-10-01');
    check('the first thing logged counts, also a run or a ride; an open session does not; nothing logged = no date',
      compareFrom([], later, [], 30) === '2026-12-03' && compareFrom(one, later, [{ date: '2026-09-30T18:00', sport: 'bike' }], 30) === '2026-11-28'
      && compareFrom([S('x', '2026-09-01T07:00', null, 'Home', [], 'active')], later, [], 30) === '2026-12-03' && compareFrom([], [], [], 30) === null);
  }

  section('Target hit: heavier and at least as strong counts');
  {
    const lp = { ...classify('Leg Press (Machine)'), id: 'lp' }, bss = { ...classify('Bulgarian Split Squat (Dumbbell)'), id: 'bss' };
    const tg = (weight, repsBySet) => ({ kind: 'rec', weight, reps: Math.min(...repsBySet), repsBySet, sets: repsBySet.length });
    check('Leg Press 80×10, 80×10 vs target 70 × 11, 12 → 2/2', targetHits({ sets: [{ w: 80, r: 10 }, { w: 80, r: 10 }], target: tg(70, [11, 12]) }, lp).hit === 2);
    check('Bulgarian 30 kg × R10/L10 vs target 24 kg × 11/side → 2/2', targetHits({ sets: [{ w: 30, rR: 10, rL: 10 }, { w: 30, rR: 10, rL: 10 }], target: tg(24, [11, 11]) }, bss).hit === 2);
    check('exactly the target → hit', targetHits({ sets: [{ w: 70, r: 11 }], target: tg(70, [11]) }, lp).hit === 1);
    check('lighter with more reps (60×13 vs 70×11) → not hit', targetHits({ sets: [{ w: 60, r: 13 }], target: tg(70, [11]) }, lp).hit === 0);
    check('heavier but much weaker (80×5 vs 70×11) → not hit', targetHits({ sets: [{ w: 80, r: 5 }], target: tg(70, [11]) }, lp).hit === 0);
    const dayS = { id: 'd', start: '2026-12-01T09:00', status: 'done', entries: [{ exId: 'lp', sets: [{ w: 80, r: 10 }, { w: 80, r: 10 }], target: tg(70, [11, 12]) }] };
    check('a heavier day like that → "You nailed it."', sessionVerdict(dayS, [{ id: 'old', start: '2026-11-01T09:00', status: 'done', entries: [{ exId: 'lp', sets: [{ w: 80, r: 12 }] }] }, dayS], id => ({ lp })[id]).title === 'You nailed it.');
  }

  section('Duration typing');
  const cases = { '003000': '30:00', '3000': '30:00', '4530': '45:30', '13000': '1:30:00', '45': '45:00', '45:30': '45:30', '1:30:00': '1:30:00' };
  for (const [inp, want] of Object.entries(cases)) check(`"${inp}" → ${want}`, fmtDur(parseDur(inp)) === want, fmtDur(parseDur(inp)));
  check('invalid "4:75" → rejected', parseDur('4:75') === null);

  section('Muscle volume');
  const byId = { [bench.id]: bench, [cc.id]: cc };
  const vol = muscleVolume([{ entries: [{ exId: bench.id, sets: [{ w: 16, r: 10 }, { w: 16, r: 9 }] }, { exId: cc.id, sets: [{ w: 12, rR: 9, rL: 8 }] }] }], id => byId[id], (e, x) => workingSets(e, x).length);
  check('bench 2 sets → chest 2, triceps 1, front delts 1', vol.chest === 2 && vol.triceps === 1 && vol.fdelt === 1, JSON.stringify(vol));
  check('curl 1 set → biceps 1, forearms ¼', vol.biceps === 1 && vol.forearms === 0.25, JSON.stringify(vol));
  const mob = n => ({ ...classify(n), id: n });
  check('glute bridge and clamshell count fully for glutes', JSON.stringify(musclesOf(mob('Single Leg Glute Bridge'))) === JSON.stringify({ glutes: 1, hams: 0.5 }) && musclesOf(mob('Clamshell')).glutes === 1);
  check('plank counts for abs, Copenhagen plank for adductors', musclesOf(mob('Plank')).abs === 1 && musclesOf(mob('Copenhagen Plank')).adductors === 1);
  check('running drills and stretches are not on the map', ['High Knees', 'A Skip', 'Toe Tap', 'Hip Flexor Stretch', 'Stretching'].every(n => musclesOf(mob(n)) === null));
  const gb = mob('Single Leg Glute Bridge'), mobVol = muscleVolume([{ entries: [{ exId: gb.id, sets: [{ rR: 30, rL: 30 }, { rR: 30, rL: 30 }] }] }], () => gb, (e, x) => workingSets(e, x).length);
  check('2 sets of 30 single leg glute bridges → glutes 2 sets, hamstrings 1', mobVol.glutes === 2 && mobVol.hams === 1, JSON.stringify(mobVol));

  section('Training program: muscle map and library');
  check('rows train the upper back first (upper back 1, lats ½)', ['Seated Cable Row', 'Single Arm Cable Row', 'Dumbbell Row', 'Bent Over Row (Smith Machine)', 'Bent Over Row (Dumbbell)'].every(n => MUSCLE_MAP[n].upperback === 1 && MUSCLE_MAP[n].lats === 0.5));
  check('pulldowns and pull-ups stay lats 1', MUSCLE_MAP['Lat Pulldown (Cable)'].lats === 1 && MUSCLE_MAP['Pull Up'].lats === 1);
  check('19 program exercises added to the library, once each, each with its own muscle map', ADDED_V30.length === 19 && ADDED_V30.every(n => STARTER.filter(x => x === n).length === 1 && MUSCLE_MAP[n] && classify(n).kind === 'lift'));
  check('every exercise the program can choose is in the library with its own muscle map', Object.values(PG.NEED).flat().every(n => STARTER.includes(n) && MUSCLE_MAP[n]));

  section('v5.7: 24 more exercises, and Replace');
  {
    const lib = STARTER.map(classify).map(e => ({ ...e, id: e.name })), by = n => lib.find(e => e.name === n);
    check('24 exercises added, once each, each with its own muscle map and a main muscle', ADDED_V57.length === 24 && ADDED_V57.every(n => STARTER.filter(x => x === n).length === 1 && MUSCLE_MAP[n] && mainMuscles(by(n)).length));
    const no = ADDED_V57.filter(n => { const e = by(n), body = ['Pull Up (Assisted)', 'Chest Dip', 'Inverted Row', 'Back Extension', 'Nordic Hamstring Curl'].includes(n);
      const want = n === 'Farmers Walk' ? 'carry' : body || n === 'Ab Wheel Rollout' ? 'r' : 'wr'; return e.format !== want || e.kind !== (/Ab Wheel|Cable Crunch|Pallof/.test(n) ? 'core' : 'lift') || (/\(Barbell\)/.test(n) && e.equipment !== 'barbell') || (/\(Machine\)/.test(n) && e.equipment !== 'machine'); });
    check('each is logged the right way (weight, reps only, or a carry)', !no.length, no.join(', '));
    check('the program does not choose the new exercises by itself', !Object.values(PG.NEED).flat().some(n => ADDED_V57.includes(n)));
    check('Dumbbell Pullover counts for chest first', MUSCLE_MAP['Dumbbell Pullover'].chest === 1 && MUSCLE_MAP['Dumbbell Pullover'].lats === 0.5 && by('Dumbbell Pullover').group === 'chest');
    const GYM = ['dumbbell', 'barbell', 'machine', 'cable', 'smith', 'bodyweight', 'bar'], a = { days: 3, minutes: 60, prio: ['Back', 'Shoulders'], equip: GYM, avoid: [] };
    const home = { ...a, equip: ['dumbbell', 'bodyweight'] };
    const opt = (n, o) => PG.optionsFor(by(n), lib, o).map(e => e.name);
    const few = Object.entries(PG.NEED).flatMap(([m, l]) => l.map(n => [m, n])).filter(([m, n]) => !opt(n, { answers: a, m }).length);
    check('with a full gym, every exercise of the program has something to replace it with', !few.length, JSON.stringify(few));
    check('Replace: same main muscle, only your equipment, not what is already in the day', (() => { const g = opt('Lat Pulldown (Cable)', { answers: a, m: 'lats', taken: ['Pull Up'] }), h = opt('Lat Pulldown (Cable)', { answers: home, m: 'lats' });
      return g.includes('Lat Pulldown (Machine)') && g.includes('Pull Up (Assisted)') && !g.includes('Pull Up') && !g.includes('Lat Pulldown (Cable)') && !g.includes('Dumbbell Pullover') && !h.some(n => /Cable|Machine|Pull Up/.test(n)); })());
    check('Replace follows "go easy on"', !opt('Leg Press (Machine)', { answers: { ...a, easy: ['Knees'] }, m: 'quads' }).includes('Hack Squat (Machine)') && opt('Leg Press (Machine)', { answers: a, m: 'quads' }).includes('Hack Squat (Machine)'));
    check('without a program Replace still offers the same muscle', opt('Bench Press (Dumbbell)').includes('Bench Press (Barbell)') && opt('Crunch').includes('Cable Crunch'));
    const g = PG.generate(a, { sets: 2 }), d = g.sessions.findIndex(s => s.items.some(x => x.m === 'lats')), old = g.sessions[d].items.find(x => x.m === 'lats').n;
    const r = PG.replaceInLock(g, { ...a, avoid: [old] }, old, 'Pull Up (Assisted)').g, at = g.sessions[d].items.findIndex(x => x.n === old);
    check('a chosen exercise takes the place of the old one, in the same spot', r.sessions[d].items[at].n === 'Pull Up (Assisted)' && r.sessions[d].items[at].m === 'lats' && !r.sessions.some(s => s.items.some(x => x.n === old)));
    const first = g.sessions[0].items[0].n, mv = PG.moveInLock(g, 0, first, 1);
    check('Down moves it one place, in that day only; the first cannot go up', mv.sessions[0].items[1].n === first && JSON.stringify(mv.sessions.slice(1)) === JSON.stringify(g.sessions.slice(1)) && PG.moveInLock(g, 0, first, -1) === g);
    const rm = PG.removeFromLock(g, first), one = { ...g, sessions: [{ ...g.sessions[0], items: [g.sessions[0].items[0]] }] };
    check('Remove takes it out of every day; the last exercise of a day stays', !rm.sessions.some(s => s.items.some(x => x.n === first)) && PG.removeFromLock(one, first) === null);
  }

  section('v5.7: Farmers Walk (weight with distance or time)');
  {
    const fw = { ...classify('Farmers Walk'), id: 'fw' }, S1 = (id, day, sets) => ({ id, start: `2026-11-${day}T07:00`, location: 'Gym', status: 'done', entries: [{ exId: 'fw', order: 0, sets }] });
    const m = (w, m) => ({ w, m, doneAt: 1, drop: [] }), t = (w, sec) => ({ w, sec, doneAt: 1, drop: [] }), ex = () => fw;
    const all = [S1('a', '01', [m(40, 30), m(40, 30)]), S1('b', '03', [t(40, 75)])];
    check('written as 40 kg × 30 m, or 40 kg × 1:15', setsLine(all[0].entries[0], fw).includes('40 kg × 30 m') && setsLine(all[1].entries[0], fw) === '40 kg × 1:15', setsLine(all[0].entries[0], fw) + ' | ' + setsLine(all[1].entries[0], fw));
    check('no automatic target, only the last session', recommend(fw, { location: 'Gym', sleep: 8, start: '2026-11-05T07:00', position: 0 }, { sessions: all, learned: {} }).kind === 'last' && recommend(fw, { location: 'Gym', start: '2026-11-05T07:00', position: 0 }, { sessions: [], learned: {} }).kind === 'none');
    const v = sets => sessionVerdict(S1('c', '05', sets), all, ex).bests;
    check('New best compares metres with metres and time with time only', v([m(40, 35)]).length === 1 && v([m(40, 60)])[0].prev.r === 30 && v([t(40, 60)]).length === 0 && v([t(40, 80)]).length === 1 && v([m(38, 90)]).length === 0, JSON.stringify(v([t(40, 60)])));
    check('both units in one session: a best for each', v([m(44, 30), t(44, 75)]).length === 2);
    const csv = (r, km, s) => `"title","start_time","end_time","description","exercise_title","superset_id","exercise_notes","set_index","set_type","weight_kg","reps","distance_km","duration_seconds","rpe"\n"W","5 Nov 2026, 07:00","5 Nov 2026, 08:00","","Farmers Walk",,"",0,"normal",40,${r},${km},${s},\n`;
    const h1 = convertHevy(csv('', 0.03, ''), ''), h2 = convertHevy(csv(12, '', ''), '');
    check('from Hevy: distance stays metres; one logged with reps stays weight + reps', h1.exercises[0].format === 'carry' && Math.round(h1.sessions[0].entries[0].sets[0].m) === 30 && h2.exercises[0].format === 'wr' && h2.sessions[0].entries[0].sets[0].r === 12);
  }

  section('Training program: rules hold for every choice');
  {
    const P = PG.PRIORITIES, prios = [[], ...P.map(x => [x]), ...P.flatMap((a, i) => P.slice(i + 1).map(b => [a, b]))];
    const GYM = ['dumbbell', 'barbell', 'machine', 'cable', 'smith', 'bodyweight', 'bar'], DB = ['dumbbell', 'bodyweight'];
    const bad = {}; let runs = 0;
    const flag = (k, ex) => { (bad[k] ||= ex); };
    for (const equip of [GYM, DB]) for (const sets of [2, 3]) for (const d of [2, 3, 4, 5, 6]) for (const split of PG.SPLIT_OPTIONS[d]) for (const minutes of [45, 60, 90]) for (const prio of prios) {
      const a = { days: d, split, minutes, prio, equip, exp: 'Over 3 years' }; runs++;
      const g = PG.generate(a, { sets });
      const tag = `${d}×${minutes} ${split} ${sets} sets ${prio.join('+') || '-'} ${equip === DB ? 'dumbbells' : 'gym'}`;
      if (g.fail) { flag('generator gave up', tag); continue; }
      const direct = {};
      for (const s of g.sessions) {
        if (s.items.length > g.S) flag('too many exercises in a session', tag);
        const c = {}; for (const x of s.items) { c[x.m] = (c[x.m] || 0) + 1; direct[x.m] = (direct[x.m] || 0) + 1; }
        for (const m of ['sdelt', 'rdelt', 'biceps', 'triceps', 'calves', 'abs']) if ((c[m] || 0) > (g.prioM.includes(m) ? 2 : 1)) flag('small muscle twice in a session', tag);
        const mv = s.items.filter(x => !(x.m === 'sdelt' && g.prioM.includes('sdelt'))).map(x => x.n.replace(/\s*\(.*\)$/, ''));
        if (new Set(mv).size < mv.length) flag('same movement twice in a session', tag);
        for (const x of s.items) { if (!MUSCLE_MAP[x.n]) flag('exercise without muscle map', tag); if (!equip.includes(PG.equipOf(x.n))) flag('equipment not available', tag); }
        if (!s.name) flag('day without a name', tag);
      }
      if (!direct.biceps || !direct.triceps) flag('biceps or triceps not trained directly', tag);
      for (const m of PG.TRACKED) if (!direct[m] && !g.notes.some(n => n.startsWith(PG.NAME[m]) || (m === 'fdelt' && n.startsWith('No overhead')))) flag(`${m} not trained and not explained`, tag);
      for (const m of PG.TRACKED) if ((g.vol[m] || 0) > 20) flag('a muscle over 20 sets a week', tag);
      if (prio.length && !g.prio.length && !g.notes.some(n => n.startsWith('Priorities off'))) flag('priorities dropped without a note', tag);
      if (PG.backShort(g) > 0 && !g.notes.some(n => n.startsWith('Back: no room'))) flag('back below chest without a note', tag);
      if (PG.latsDaysPossible(g) && g.sessions.filter(s => s.items.some(x => x.m === 'lats')).length < 2 && !g.notes.some(n => /^(Back: no room|Lats: one session)/.test(n))) flag('lats in one session without a note', tag);
    }
    check(`${runs} programs: no rule broken`, !Object.keys(bad).length, JSON.stringify(bad));
    let rot = 0;
    for (const prio of prios) {
      const ws = [0, 1, 2, 3, 4, 5].map(week => PG.generate({ days: 3, minutes: 60, prio, equip: GYM }, { sets: 2, week }));
      for (const m of PG.BIG) if (!ws[0].prioM.includes(m) && Math.max(...ws.map(g => g.vol[m] || 0)) < 4) rot++;
    }
    check('3 × 60: every big muscle that is not a priority gets 4 sets at least once in 6 weeks (rotation)', rot === 0, `${rot} missed`);
  }

  section('Training program: example (3 × 60, Back + Shoulders, full gym, 2 sets)');
  {
    const GYM = ['dumbbell', 'barbell', 'machine', 'cable', 'smith', 'bodyweight', 'bar'];
    const g = PG.generate({ days: 3, minutes: 60, prio: ['Back', 'Shoulders'], equip: GYM }, { sets: 2 });
    check('7 exercises a session, 2 sets', g.S === 7 && g.sets === 2 && g.sessions.every(s => s.items.length === 7));
    check('days named from their first main lifts', g.sessions.map(s => s.name).join(' | ') === 'Back & Quads | Back & Hamstrings | Back & Chest', g.sessions.map(s => s.name).join(' | '));
    check('Day 2 exercises in order', g.sessions[1].items.map(x => x.n).join(', ') === 'Lat Pulldown (Cable), Dumbbell Row, Romanian Deadlift (Dumbbell), Hip Thrust (Smith Machine), Chest Press (Machine), Face Pull (Cable), Lateral Raise (Dumbbell)', g.sessions[1].items.map(x => x.n).join(', '));
    check('never a front raise', !g.sessions.some(s => s.items.some(x => /front raise/i.test(x.n))));
    const off = PG.generate({ days: 2, minutes: 60, prio: ['Back'], equip: GYM }, { sets: 2 });
    check('2 × 60 (14 exercises a week): priorities off, with the reason', !off.prio.length && /^Priorities off: 2 sessions of 7 exercises = 14 a week/.test(off.notes[0]), off.notes[0]);
    const none = PG.generate({ days: 3, minutes: 60, prio: [], equip: GYM }, { sets: 2 });
    const runner = PG.generate({ days: 3, minutes: 60, prio: [], equip: GYM, cardio: '3–4' }, { sets: 2 });
    check('running 3+ times a week: legs get no extra sets', ['quads', 'hams', 'glutes', 'calves'].every(m => (runner.vol[m] || 0) <= (none.vol[m] || 0)));
    check('Get stronger: the 2 main lifts are compound lifts', PG.strengthLifts(g).length === 2 && PG.strengthLifts(g).every(n => !PG.isIsolation(n)), PG.strengthLifts(g).join(', '));
  }

  section('Training program: back keeps up with chest (3 × 75, Chest + Arms, gym with pull-up bar, 2 sets)');
  {
    const g = PG.generate({ days: 3, minutes: 75, prio: ['Chest', 'Arms'], equip: ['dumbbell', 'machine', 'cable', 'bodyweight', 'bar'] }, { sets: 2 });
    const cnt = ms => g.sessions.reduce((t, s) => t + s.items.filter(x => ms.includes(x.m)).length, 0);
    const list = g.sessions.map(s => s.items.map(x => x.n).join(', ')).join(' | ');
    check('back gets at least 4 exercises a week, at most one fewer than chest (Chest is a priority)', cnt(['lats', 'upperback']) >= 4 && cnt(['lats', 'upperback']) >= cnt(['chest']) - 1, list);
    check('lats in 2 sessions, one of them Pull Up', g.sessions.filter(s => s.items.some(x => x.m === 'lats')).length === 2 && list.includes('Pull Up'), list);
    check('chest is still the most trained big muscle', PG.BIG.every(m => m === 'chest' || cnt([m]) <= cnt(['chest'])), list);
    check('biceps and triceps still trained directly', cnt(['biceps']) >= 2 && cnt(['triceps']) >= 2, list);
    check('no note: everything fits', !g.notes.some(n => /^(Back: no room|Lats: one session)/.test(n)), g.notes.join(' / '));
  }

  section('Training program: the list is locked for a cycle');
  {
    const GYM = ['dumbbell', 'barbell', 'machine', 'cable', 'smith', 'bodyweight', 'bar'];
    const a = { days: 3, minutes: 60, prio: ['Back', 'Shoulders'], equip: GYM };
    const g = PG.generate(a, { sets: 2 }), names = s => s.items.map(x => x.n);
    check('a cycle is 6 weeks; the deload week ends it', PG.CYCLE_WEEKS === 6 && PG.cycleOf(5) === 0 && PG.cycleOf(6) === 1 && PG.isDeloadWeek(5));
    const down = PG.paceLock(g, PG.generate(a, { sets: 2, perSession: 6 }));
    check('one exercise fewer: only the end of each session goes, the rest keeps its order', down.S === 6 && down.sessions.every((s, i) => s.items.length === 6 && names(s).join() === names(g.sessions[i]).filter(n => names(s).includes(n)).join() && names(s).every(n => names(g.sessions[i]).includes(n))), down.sessions.map(s => names(s).join(', ')).join(' | '));
    check('one fewer never removes the only biceps or triceps exercise of the week', ['biceps', 'triceps'].every(m => down.sessions.some(s => s.items.some(x => x.m === m))));
    const up = PG.paceLock(g, PG.generate(a, { sets: 2, perSession: 8 }));
    check('one exercise more: every exercise stays, one is added per session', up.S === 8 && up.sessions.every((s, i) => s.items.length === 8 && names(g.sessions[i]).every(n => names(s).includes(n))), up.sessions.map(s => names(s).join(', ')).join(' | '));
    const rdl = 'Romanian Deadlift (Dumbbell)', r = PG.replaceInLock(g, { ...a, avoid: [rdl] }, rdl);
    const i = g.sessions.findIndex(s => names(s).includes(rdl));
    check('replace: only that exercise changes, same place, same muscle', !r.gone && r.g.sessions.every((s, k) => s.items.every((x, j) => (k === i && g.sessions[k].items[j].n === rdl ? x.m === 'hams' && x.n !== rdl : x.n === g.sessions[k].items[j].n))), names(r.g.sessions[i]).join(', '));
  }

  section('Training program: adapts to the trend');
  {
    const S4 = (planned, done, mins = 55, from = '2026-11-02') => Array.from({ length: 4 }, (_, i) => { const d = new Date(Date.parse(from) + i * 2 * 864e5).toISOString().slice(0, 10); return { start: `${d}T07:00`, end: `${d}T07:${String(mins).padStart(2, '0')}`, planned, done }; });
    const st = { perSession: 7, minutes: 60, days: 3, lastChange: null };
    let r = PG.adaptPace(st, S4(7, 6), '2026-11-12');
    check('3 of 4 sessions not finished → one exercise fewer', r.perSession === 6 && /6 exercises a session/.test(r.change.text));
    r = PG.adaptPace(st, S4(7, 7), '2026-11-12');
    check('all 4 finished within the time → one exercise more', r.perSession === 8 && /within 60 min/.test(r.change.text));
    r = PG.adaptPace(st, [...S4(7, 7).slice(0, 3), { start: '2026-11-08T07:00', end: '2026-11-08T08:20', planned: 7, done: 7 }], '2026-11-12');
    check('all finished but one over the time → no change', r.perSession === 7 && !r.change);
    r = PG.adaptPace(st, [...S4(7, 7).slice(0, 2), ...S4(7, 6).slice(0, 2)], '2026-11-12');
    check('2 of 4 not finished → no change', r.perSession === 7 && !r.change);
    r = PG.adaptPace(st, S4(7, 7).slice(0, 3), '2026-11-12');
    check('fewer than 4 sessions → no change', !r.change);
    r = PG.adaptPace({ ...st, lastChange: '2026-11-09' }, S4(7, 7, 55, '2026-11-09'), '2026-11-14');
    check('changed less than a week ago → wait', !r.change);
    r = PG.adaptPace({ ...st, lastChange: '2026-11-01' }, [...S4(7, 6, 55, '2026-10-20'), ...S4(7, 7, 55, '2026-11-02')], '2026-11-12');
    check('only sessions since the last change count', r.perSession === 8);
    r = PG.adaptPace({ ...st, perSession: 4, days: 2 }, S4(4, 2), '2026-11-12');
    check('never below 8 exercises a week (2 days → 4)', r.perSession === 4 && !r.change);
    r = PG.adaptPace({ ...st, perSession: 10 }, S4(10, 10), '2026-11-12');
    check('never above 10 a session', r.perSession === 10);
    const sess = n => Array.from({ length: 6 }, () => ({ entries: Array.from({ length: 5 }, () => ({ n })) }));
    check('sets habit: logs of 2 sets → 2, of 3 sets → 3, new user → 2', PG.setsHabit(sess(2), e => e.n) === 2 && PG.setsHabit(sess(3), e => e.n) === 3 && PG.setsHabit(sess(3).slice(0, 3), e => e.n) === 2);
    check('skipped in the last 2 sessions that planned it → suggestion', JSON.stringify(PG.skippedTwice([{ plannedNames: ['A', 'B'], doneNames: ['B'] }, { plannedNames: ['A'], doneNames: [] }])) === '["A"]');
    check('skipped once → nothing', PG.skippedTwice([{ plannedNames: ['A'], doneNames: [] }, { plannedNames: ['A'], doneNames: ['A'] }]).length === 0);
    check('deload every 6th week, half the sets rounded up', PG.isDeloadWeek(5) && !PG.isDeloadWeek(4) && PG.isDeloadWeek(11) && PG.deloadSets(2) === 1 && PG.deloadSets(3) === 2);
    check('program week from the start date', PG.programWeek('2026-11-01', '2026-11-07T10:00') === 0 && PG.programWeek('2026-11-01', '2026-11-08') === 1);
  }

  section('v4.4: the program follows the equipment you have now');
  {
    const base = { goal: 'Build muscle', exp: 'Over 3 years', days: 3, split: 'Full body', minutes: 60, prio: [], equip: ['dumbbell', 'bodyweight'], noMachines: [], cardio: '3–4', easy: [], avoid: [] };
    const items = g => g.sessions.flatMap(s => s.items), eq = n => PG.equipOf(n), NEW = ['machine', 'cable'];
    const gymA = { ...base, equip: [...base.equip, ...NEW] };
    for (const [days, minutes, split] of [[3, 60, 'Full body'], [2, 60, 'Full body'], [4, 60, 'Upper / Lower'], [5, 75, 'Upper / Lower + PPL'], [6, 90, 'Push / Pull / Legs']]) {
      const g = PG.generate({ ...gymA, days, minutes, split }, { sets: 2, fresh: NEW });
      const miss = PG.TRACKED.filter(m => items(g).some(x => x.m === m) && PG.NEED[m].some(n => NEW.includes(eq(n))) && !items(g).some(x => x.m === m && NEW.includes(eq(x.n))));
      check(`added machines + cables (${days} × ${minutes}, ${split}): every muscle with a machine or cable option uses one`, !miss.length, miss.join(', '));
    }
    const g = PG.generate(gymA, { sets: 2, fresh: NEW }), names = items(g).map(x => x.n);
    check('the shoulder press slot uses the machine; RDL gives way to a leg curl machine', names.includes('Seated Shoulder Press (Machine)') && names.some(n => /Leg Curl \(Machine\)/.test(n)), names.join(', '));
    check('dumbbells still show up in the same week (variety, no ranking)', items(g).some(x => eq(x.n) === 'dumbbell'), names.join(', '));
    const noCable = PG.generate({ ...gymA, equip: ['dumbbell', 'bodyweight', 'machine'] }, { sets: 2 });
    check('equipment removed: no cable exercise is left', !items(noCable).some(x => eq(x.n) === 'cable'), items(noCable).map(x => x.n).join(', '));
    const before = PG.generate(base, { sets: 2 }), same = PG.generate(gymA, { sets: 2 });
    check('without the Change answers diff, nothing is forced (same rules as before)', items(before).length === items(same).length);
    // B: the rotation moves on each cycle, so a one-slot muscle does not always get its first option.
    const c0 = PG.generate(gymA, { sets: 2, week: 0 }), c1 = PG.generate(gymA, { sets: 2, week: 1 });
    const pickOf = (gg, m) => items(gg).filter(x => x.m === m).map(x => x.n).join();
    const moved = ['fdelt', 'rdelt', 'upperback', 'hams'].filter(m => pickOf(c0, m) !== pickOf(c1, m));
    check('next cycle: one-slot muscles move to another option (front delts, rear delts, upper back, hamstrings)', moved.length >= 3, moved.join(', '));
    // D: Multi press (chest + shoulder) allows both machine presses.
    const labels = PG.MACHINES.map(([k]) => k), mOnly = { ...base, equip: ['dumbbell', 'bodyweight', 'machine'] };
    check('"Multi press (chest + shoulder)" is a machine choice that gives Chest Press and Seated Shoulder Press', PG.MACHINES.some(([k, ns]) => k === PG.MULTI_PRESS && ns.join() === 'Chest Press (Machine),Seated Shoulder Press (Machine)'));
    const onlyMulti = PG.generate({ ...mOnly, noMachines: labels.filter(k => k !== PG.MULTI_PRESS) }, { sets: 2, fresh: ['machine'] });
    const mach = items(onlyMulti).filter(x => eq(x.n) === 'machine').map(x => x.n);
    check('only Multi press ticked: the machine presses appear, no other machine', mach.length > 0 && mach.every(n => ['Chest Press (Machine)', 'Seated Shoulder Press (Machine)'].includes(n)), mach.join(', '));
    const none = PG.generate({ ...mOnly, noMachines: labels }, { sets: 2, fresh: ['machine'] });
    check('every machine unticked (Multi press too): no machine exercise', !items(none).some(x => eq(x.n) === 'machine'));
    const chestOff = PG.generate({ ...mOnly, noMachines: ['Chest press'] }, { sets: 2, fresh: ['machine'] });
    check('Chest press unticked but Multi press ticked: the chest press machine is still allowed', items(chestOff).some(x => x.n === 'Chest Press (Machine)'), items(chestOff).map(x => x.n).join(', '));
  }

  section('v4.4: Knee Drive (Band)');
  {
    const k = classify('Knee Drive (Band)');
    check('Knee Drive (Band): mobility, reps per side, in the starter list and added on update', k.kind === 'mobility' && k.format === 'r' && k.perSide && STARTER.includes('Knee Drive (Band)') && ADDED_V44.includes('Knee Drive (Band)'), JSON.stringify([k.kind, k.format, k.perSide]));
    check('Knee Drive is a running drill: not on the muscle map', musclesOf(k) === null);
  }

  section('v4.4: bike and swim');
  {
    const legs = classify('Goblet Squat'), bench = classify('Bench Press (Dumbbell)');
    const ses = e => ({ id: 's', start: '2026-11-15T06:40', location: 'Home', status: 'done', entries: [{ exId: e.id, order: 0, sets: [{ w: 20, r: 10 }, { w: 20, r: 10, rir: 2 }] }] });
    const ctx = { location: 'Home', start: '2026-11-18T06:40', position: 0 };
    const bike = (min, date = '2026-11-17T10:40') => ({ id: 'b', date, sport: 'bike', setting: 'Indoor', durSec: min * 60, dist: 30 });
    const base = recommend(legs, ctx, { sessions: [ses(legs)] });
    let r = recommend(legs, ctx, { sessions: [ses(legs)], activities: [bike(95)] });
    check('95 min bike ride 20 h before → −1 rep for legs, with the reason', r.repsBySet.join() === base.repsBySet.map(x => x - 1).join() && r.reasons.some(x => x === 'Long bike ride in the last 36 h (95 min) → −1 rep for legs.'), `${base.repsBySet} → ${r.repsBySet} ${r.reasons}`);
    r = recommend(legs, ctx, { sessions: [ses(legs)], activities: [bike(60)] });
    check('60 min bike ride → no change', r.repsBySet.join() === base.repsBySet.join(), `${r.repsBySet}`);
    r = recommend(legs, ctx, { sessions: [ses(legs)], activities: [bike(95, '2026-11-16T06:00')] });
    check('long bike ride more than 36 h before → no change', r.repsBySet.join() === base.repsBySet.join());
    const long = { id: 'r', date: '2026-11-17T06:00', type: 'Long', distKm: 18, durSec: 6600 };
    r = recommend(legs, ctx, { sessions: [ses(legs)], runs: [long], activities: [bike(120)] });
    check('long run + long bike ride → still −1, not −2', r.repsBySet.join() === base.repsBySet.map(x => x - 1).join() && r.reasons.filter(x => /^Long (run|bike ride)/.test(x)).length === 1, `${r.repsBySet} ${r.reasons}`);
    r = recommend(bench, ctx, { sessions: [ses(bench)], activities: [bike(120)] });
    check('a long bike ride does not change chest', r.reasons.every(x => !/bike/.test(x)));
    const swim = { id: 'w', date: '2026-11-17T10:40', sport: 'swim', durSec: 7200, dist: 3000 };
    r = recommend(legs, ctx, { sessions: [ses(legs)], activities: [swim] });
    check('a long swim does not change legs (bike only)', r.repsBySet.join() === base.repsBySet.join());
    // Overview: bike and swim counted on their own; running km, runs and pace unchanged.
    const runs = [{ id: 'r1', date: '2026-11-27T06:00', type: 'Easy', distKm: 6, durSec: 2880, location: 'Home' }];
    const acts = [{ id: 'a1', date: '2026-11-20T18:00', sport: 'bike', durSec: 4500, dist: 32, location: 'Gym' },
      { id: 'a2', date: '2026-11-21T18:00', sport: 'swim', durSec: 1680, dist: 1000, location: 'Offshore' },
      { id: 'a3', date: '2026-10-10T18:00', sport: 'bike', durSec: 3600, dist: null, location: 'Home' }];
    const o0 = overview([], runs, () => null, '2026-11-28', 30), o = overview([], runs, () => null, '2026-11-28', 30, acts);
    check('overview: 1 bike ride + 1 swim now (1h 43m), 1 bike ride before', o.cur.bikes === 1 && o.cur.swims === 1 && o.cur.actSec === 6180 && o.prev.bikes === 1 && o.prev.swims === 0, JSON.stringify([o.cur.bikes, o.cur.swims, o.cur.actSec, o.prev.bikes]));
    check('overview: running runs, km and easy pace are unchanged by bike and swim', o.cur.runs === o0.cur.runs && o.cur.km === o0.cur.km && o.cur.easyPace === o0.cur.easyPace);
    check('overview: where you trained counts bike and swim with a location', o.cur.loc.Gym === 1 && o.cur.loc.Offshore === 1 && o.cur.loc.Home === 1 && o.prev.loc.Home === 1, JSON.stringify(o.cur.loc));
    // Hevy: Cycling and Swimming rows become bike and swim, not lift entries.
    const h = convertHevy(cardioHevyCsv(), '', []);
    const hb = h.activities.find(a => a.sport === 'bike'), hs = h.activities.find(a => a.sport === 'swim');
    check('Hevy: Cycling → bike (30 km, 60 min), Swimming → swim (1,200 m, 30 min)', hb && hb.dist === 30 && hb.durSec === 3600 && hs && hs.dist === 1200 && hs.durSec === 1800, JSON.stringify(h.activities));
    check('Hevy: bike and swim are not lift entries; the lift stays', h.sessions.length === 1 && h.sessions[0].entries.length === 1 && !h.exercises.some(e => /cycling|swimming/i.test(e.name)) && h.runs.length === 0, JSON.stringify(h.exercises.map(e => e.name)));
  }
}


// ---------- 2. app in a real browser ----------
function startServer() {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.woff2': 'font/woff2' };
  const srv = http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]);
    // Like Cloudflare: /index.html redirects to '/', and api/* exists only there. srv.cloud: the real cloud/worker.js with a small local database; without it, GitHub Pages.
    if (p === '/index.html') { res.writeHead(307, { Location: '/' }); res.end(); return; }
    if (srv.cloud && p.startsWith('/api/')) { srv.cloud.answer(req, res); return; }
    if (p.endsWith('/')) p += 'index.html';
    if (srv.cloud && p === '/index.html') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(fs.readFileSync(path.join(ROOT, 'dist/index.html'))); return; }
    const f = path.join(ROOT, p);
    if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise(r => srv.listen(0, '127.0.0.1', () => r(srv)));
}

// Chrome itself logs api/me answering 401 (not signed in) or having no internet. Both are expected; nothing else is let through.
const loginAnswer = m => /\/api\/(me|sync)/.test(m.location().url) && /status of 4(01|09)|ERR_INTERNET_DISCONNECTED/.test(m.text());

// ---------- the login server, with a real database and a fake Google ----------
const OWNER = 'the.owner@gmail.com', ORIGIN = 'https://app.test';
function fakeD1() {
  const { DatabaseSync } = loadSqlite(), db = new DatabaseSync(':memory:');
  const prep = (sql, args = []) => ({
    bind: (...a) => prep(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => { const s = db.prepare(sql); return s.columns().length ? { results: s.all(...args), meta: { changes: 0 } } : { results: [], meta: { changes: Number(s.run(...args).changes) } }; },
  });
  return { raw: db, prepare: sql => prep(sql), batch: async list => { db.exec('BEGIN'); try { const out = []; for (const x of list) out.push(await x.run()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; } } };
}
function loadSqlite() { const w = process.emitWarning; process.emitWarning = () => {}; try { return require('node:sqlite'); } finally { process.emitWarning = w; } }
// Google's answer to "trade this code". who: the account; change: what is wrong with the answer.
const google = { who: null, change: {}, status: 200, asked: [], nonce: '' };
const realFetch = globalThis.fetch;
globalThis.fetch = async (to, init) => {
  if (String(to) !== 'https://oauth2.googleapis.com/token') return realFetch(to, init);
  google.asked.push(Object.fromEntries(init.body));
  const t = { iss: 'https://accounts.google.com', aud: 'client-1', exp: Math.floor(Date.now() / 1000) + 3600, nonce: google.nonce, email_verified: true, ...google.who, ...google.change };
  return new Response(JSON.stringify({ id_token: `x.${Buffer.from(JSON.stringify(t)).toString('base64url')}.y` }), { status: google.status });
};
async function cloudServer() {
  const { default: worker } = await import(pathToFileURL(path.join(ROOT, 'cloud/worker.js')));
  const env = { DB: fakeD1(), GOOGLE_CLIENT_ID: 'client-1', GOOGLE_CLIENT_SECRET: 'secret-1', OWNER_EMAIL: OWNER };
  return {
    env, worker, who: null, slow: 0, // who: the account chosen on Google's page in the browser tests; slow: ms per answer about the training
    answer: async function (req, res) {
      const body = await new Promise(r => { let t = ''; req.on('data', d => { t += d; }); req.on('end', () => r(t)); });
      if (this.slow && req.url.startsWith('/api/sync')) await new Promise(x => setTimeout(x, this.slow));
      const r = await worker.fetch(new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: req.headers, ...(body ? { body } : {}) }), env);
      // Instead of opening Google, answer as Google would: straight back with a code.
      const to = r.headers.get('Location');
      if (to?.startsWith('https://accounts.google.com/')) {
        const g = new URL(to).searchParams;
        Object.assign(google, { who: this.who, change: {}, status: 200, nonce: g.get('nonce') });
        r.headers.set('Location', `${g.get('redirect_uri')}?${new URLSearchParams({ state: g.get('state'), code: 'c' })}`);
      }
      const h = {}; r.headers.forEach((v, k) => { if (k !== 'set-cookie') h[k] = v; });
      res.writeHead(r.status, { ...h, 'set-cookie': r.headers.getSetCookie() }); res.end(await r.text());
    },
  };
}
// A phone without a browser: keeps its cookies and talks to the worker.
function phone(srv) {
  const jar = {};
  const call = async (p, method = 'GET', body, headers = {}) => {
    const r = await srv.worker.fetch(new Request(ORIGIN + p, { method, headers: { Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...(method === 'GET' ? {} : { Origin: ORIGIN }), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) }), srv.env);
    for (const c of r.headers.getSetCookie()) { const [, k, v] = c.match(/^([^=]+)=([^;]*)/); if (v) jar[k] = v; else delete jar[k]; }
    return r;
  };
  // where: what the callback is asked with, to try wrong answers.
  const signIn = async (who, { change = {}, status = 200, where = q => q } = {}) => {
    const to = new URL((await call('/api/login')).headers.get('Location'));
    Object.assign(google, { who, change, status, nonce: to.searchParams?.get('nonce') });
    return (await call(`/api/callback?${new URLSearchParams(where({ state: to.searchParams.get('state'), code: 'code-1' }))}`)).headers.get('Location');
  };
  return { jar, call, signIn };
}
const person = (n, email = `person${n}@example.com`) => ({ sub: `google-${n}`, email });

async function cloudTests() {
  section('Login on Cloudflare');
  const srv = await cloudServer(), db = srv.env.DB.raw, count = t => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  const owner = phone(srv), a = phone(srv), b = phone(srv);
  const first = await a.call('/api/login'), to = new URL(first.headers.get('Location')), q = Object.fromEntries(to.searchParams), trip = first.headers.getSetCookie()[0];
  check('login goes to Google, asks only for the email, and is protected (state, nonce, PKCE)', to.origin + to.pathname === 'https://accounts.google.com/o/oauth2/v2/auth' && q.scope === 'openid email' && q.redirect_uri === `${ORIGIN}/api/callback` && q.state.length === 43 && q.nonce.length === 43 && q.code_challenge.length === 43 && q.code_challenge_method === 'S256' && !to.href.includes('secret-1'));
  check('login cookies: only this address, https only, not readable by scripts', /^__Host-lrj-trip=.*; Path=\/; Max-Age=600; Secure; HttpOnly; SameSite=Lax$/.test(trip));
  check('not signed in: api/me says so, never cached', await a.call('/api/me').then(r => r.status === 401 && r.headers.get('Cache-Control') === 'no-store'));
  check('someone who is not invited is refused and nothing is kept', await a.signIn(person(1)) === '/#/login/not-invited' && count('users') === 0 && count('devices') === 0 && !a.jar['__Host-lrj']);
  check('the owner gets in without an invitation', await owner.signIn(person(0, 'the.owner@gmail.com')) === '/' && (await (await owner.call('/api/me')).json()).owner === true);
  const { createHash } = await import('node:crypto');
  const sent = google.asked.at(-1);
  check('the code is traded with the PKCE key that belongs to this login', sent.grant_type === 'authorization_code' && sent.client_secret === 'secret-1' && sent.code_verifier.length === 43 && createHash('sha256').update(sent.code_verifier).digest('base64url').length === 43);
  check('the database keeps a fingerprint of the login key, not the key', owner.jar['__Host-lrj'].length === 43 && db.prepare('SELECT hash FROM devices').all().every(r => r.hash !== owner.jar['__Host-lrj'] && r.hash === createHash('sha256').update(owner.jar['__Host-lrj']).digest('base64url')));
  const add = (who, email, m = 'POST') => who.call('/api/people', m, { email });
  const list = async who => (await (await who.call('/api/people')).json()).people;
  await add(owner, ' Person1@Example.com ');
  check('the owner adds a person; spaces and capitals do not matter', (await list(owner)).some(p => p.email === 'person1@example.com' && !p.joined));
  const wrong = [['wrong state', { where: x => ({ ...x, state: 'A'.repeat(43) }) }], ['no code', { where: x => ({ state: x.state }) }], ['another login (nonce)', { change: { nonce: 'other' } }], ['meant for another app', { change: { aud: 'client-2' } }], ['not from Google', { change: { iss: 'https://evil.test' } }], ['expired', { change: { exp: 1000 } }], ['email not verified', { change: { email_verified: false } }], ['email verified as text', { change: { email_verified: 'false' } }], ['Google refuses the code', { status: 400 }]];
  for (const [name, o] of wrong) check(`refused: ${name}`, await a.signIn(person(1), o) === '/#/login/failed' && !a.jar['__Host-lrj']);
  check('a login that was not started on this phone is refused', (await phone(srv).call('/api/callback?state=x&code=y')).headers.get('Location') === '/#/login/failed');
  check('cancelled at Google: back to the login page', await a.signIn(person(1), { where: x => ({ state: x.state, error: 'access_denied' }) }) === '/#/login/cancelled');
  check('an invited person gets in, and is not the owner', await a.signIn(person(1, 'Person1@example.com')) === '/' && await a.call('/api/me').then(r => r.json()).then(x => x.email === 'person1@example.com' && x.owner === false));
  check('the invitation belongs to the first account that used it', await b.signIn({ sub: 'google-other', email: 'person1@example.com' }) === '/#/login/not-invited');
  for (const m of ['GET', 'POST', 'DELETE']) check(`People is only for the owner: ${m} refused for others and for strangers`, (await a.call('/api/people', m, m === 'GET' ? null : { email: 'x@example.com' })).status === 403 && (await phone(srv).call('/api/people', m, m === 'GET' ? null : { email: 'x@example.com' })).status === 401);
  check('nobody becomes the owner by saying so', (await a.call('/api/people?owner=true', 'GET', null, { 'X-Email': OWNER, 'Cf-Access-Authenticated-User-Email': OWNER })).status === 403 && !(await list(owner)).some(p => p.email === 'x@example.com'));
  check('a change sent from another site is refused', (await owner.call('/api/people', 'POST', { email: 'x@example.com' }, { Origin: 'https://evil.test' })).status === 403 && (await owner.call('/api/logout', 'POST', null, { Origin: 'null' })).status === 403);
  check('nonsense instead of an email is refused', (await Promise.all(['', 'x', 'a@b', '<b>@x.com', 'a b@x.com', `${'a'.repeat(250)}@x.com`].map(e => add(owner, e)))).every(r => r.status === 400));
  await add(owner, 'first.last@gmail.com');
  check('Gmail: dots do not matter', await b.signIn(person(2, 'firstlast@gmail.com')) === '/');
  check('the owner cannot be removed', (await add(owner, 'theowner@gmail.com', 'DELETE')).status === 400);
  const a2 = phone(srv); await a2.signIn(person(1));
  check('one person, two phones: the same account', await Promise.all([a, a2].map(x => x.call('/api/me').then(r => r.json()))).then(([x, y]) => x.id === y.id) && count('users') === 3);
  await add(owner, 'person1@example.com', 'DELETE');
  check('removing a person signs out all their phones at once and deletes their sign-in', (await a.call('/api/me')).status === 401 && (await a2.call('/api/me')).status === 401 && await a.signIn(person(1)) === '/#/login/not-invited' && count('users') === 2 && count('devices') === 2);
  check('and nobody else', (await b.call('/api/me')).status === 200 && (await owner.call('/api/me')).status === 200);
  const old = Date.now() - 20 * 86400000; db.prepare('UPDATE devices SET seen = ?, expires = ?').run(old, old + 180 * 86400000);
  const again = await b.call('/api/me');
  check('a login that is used is extended to 6 months again', /Max-Age=15552000/.test(again.headers.getSetCookie()[0] || '') && db.prepare('SELECT MAX(expires) AS e FROM devices').get().e > Date.now() + 179 * 86400000);
  const key = b.jar['__Host-lrj'];
  await b.call('/api/logout', 'POST');
  check('Sign out ends the login on the server too', !b.jar['__Host-lrj'] && (await b.call('/api/me', 'GET', null, { Cookie: `__Host-lrj=${key}` })).status === 401);
  db.prepare('UPDATE devices SET expires = 1').run();
  check('an ended login is refused', (await owner.call('/api/me')).status === 401);
  for (let i = 0; i < 12; i++) await phone(srv).signIn(person(2, 'firstlast@gmail.com'));
  check('at most 10 phones per person; the oldest go first', count('devices') === 10);
  await owner.signIn(person(0, OWNER)); for (let i = 0; i < 60; i++) await add(owner, `many${i}@example.com`);
  check('at most 50 people', count('invites') === 50);
  check('everything else is not found', (await owner.call('/api/x')).status === 404 && (await owner.call('/api/me', 'POST')).status === 404);
  await syncServer(srv, owner);
  const bare = { ...srv, env: { DB: srv.env.DB } }, log = console.error; console.error = () => {};
  check('without its keys the server lets nobody in', (await phone(bare).call('/api/login')).headers.get('Location') === '/#/login/setup' && (await phone(bare).call('/api/me')).status === 503);
  const down = { ...srv, env: { ...srv.env, DB: { batch: async () => { throw new Error('down'); } } } }, d = phone(down); d.jar['__Host-lrj'] = 'A'.repeat(43);
  check('database down: a plain error, no details', await d.call('/api/me').then(async r => r.status === 500 && await r.text() === '{"error":"server"}') && await d.signIn(person(0, OWNER)) === '/#/login/failed');
  console.error = log;
}

// The training in the account: the server must keep people apart and never lose or double a record.
async function syncServer(srv, owner) {
  section('Saving to the account: the server');
  const db = srv.env.DB.raw, rows = (sql, ...a) => db.prepare(sql).all(...a);
  db.exec('DELETE FROM invites WHERE sub IS NULL');
  for (const n of [31, 32]) await owner.call('/api/people', 'POST', { email: `person${n}@example.com` });
  const a = phone(srv), b = phone(srv); await a.signIn(person(31)); await b.signIn(person(32));
  const idOf = async x => (await (await x.call('/api/me')).json()).id, A = await idOf(a), B = await idOf(b);
  const run = (id, km, t = 1000, date = '2026-12-05T06:00') => ({ k: 'runs', id, t, d: JSON.stringify({ id, date, distKm: km, durSec: 1800 }) });
  const send = (who, as, records, h) => who.call(`/api/sync?as=${as}`, 'POST', { records }, h), get = (who, as, after = '0..') => who.call(`/api/sync?as=${as}&after=${after}`);
  const all = async (who, as) => { const out = []; let after = '0..'; for (;;) { const p = await (await get(who, as, after)).json(); out.push(...p.records); if (!p.more) return out; after = p.next; } };
  check('a new account is empty', await (await get(a, A)).json().then(x => x.rev === 0 && !x.records.length && !x.more));
  check('saving works and counts up', (await (await send(a, A, [run('r1', 5), run('r2', 6)])).json()).rev === 1 && (await (await send(a, A, [run('r1', 7)])).json()).rev === 2);
  check('the same change sent twice is still one record', (await send(a, A, [run('r1', 7)])).status === 200 && (await all(a, A)).length === 2 && JSON.parse((await all(a, A)).find(x => x.id === 'r1').d).distKm === 7);
  await send(b, B, [run('r1', 99)]);
  check('A never sees the training of B, also with the same id', (await all(a, A)).every(x => JSON.parse(x.d).distKm !== 99) && (await all(b, B)).length === 1);
  check('A cannot read, change or delete the training of B by naming B', (await get(a, B)).status === 409 && (await send(a, B, [run('r1', 1)])).status === 409 && (await send(a, B, [{ k: 'runs', id: 'r1', t: 1, d: null }])).status === 409 && JSON.parse((await all(b, B))[0].d).distKm === 99);
  check('without naming the account nothing is given or saved', (await a.call('/api/sync')).status === 409 && (await a.call('/api/sync', 'POST', { records: [run('x', 1)] })).status === 409);
  check('a record cannot say whose it is', (await send(a, A, [{ ...run('r3', 3), user_id: B }])).status === 200 && rows('SELECT COUNT(*) AS n FROM records WHERE user_id = ?', B)[0].n === 1);
  check('the owner of the app has no way to read it through the app', (await get(owner, A)).status === 409 && (await owner.call(`/api/sync?as=${A}&user=${A}&owner=true`)).status === 409);
  const s = phone(srv);
  check('strangers get nothing', (await get(s, A)).status === 401 && (await send(s, A, [run('x', 1)])).status === 401);
  check('a save from another site is refused', (await send(a, A, [run('x', 1)], { Origin: 'https://evil.test' })).status === 403);
  const bad = [[], [{ ...run('x', 1), k: 'users' }], [{ ...run('x', 1), id: "x'; DROP TABLE records" }], [{ ...run('x', 1), id: 'other' }], [{ ...run('x', 1), d: '{broken' }], [{ ...run('x', 1), t: 'now' }], [{ ...run('x', 1), d: 5 }], Array.from({ length: 501 }, (_, i) => run(`m${i}`, 1))];
  check('nonsense is refused', (await Promise.all(bad.map(r => send(a, A, r)))).every(r => r.status === 400) && (await a.call(`/api/sync?as=${A}`, 'POST', 'x')).status === 400 && (await get(a, A, "0';--")).status === 400);
  check('one wrong record in a batch: none of the batch is saved', (await send(a, A, [run('good', 1), { ...run('x', 1), k: 'nope' }])).status === 400 && !(await all(a, A)).some(x => x.id === 'good'));
  check('too much at once is refused', (await send(a, A, [{ k: 'photos', id: 'p', t: 1, d: JSON.stringify({ id: 'p', data: 'x'.repeat(1950000) }) }])).status === 413);
  await send(a, A, [{ k: 'runs', id: 'r2', t: 9e15, d: null }]);
  check('deleted: other phones hear of it, the content is gone', (await all(a, A)).some(x => x.id === 'r2' && x.d === null) && rows("SELECT data, size, day FROM records WHERE user_id = ? AND id = 'r2'", A).every(x => x.data === null && x.size === 0 && x.day === null));
  check('a phone with a wrong clock cannot save a change from the future', (await all(a, A)).every(x => x.t <= Date.now()));
  for (let i = 0; i < 3; i++) await send(a, A, Array.from({ length: 400 }, (_, j) => run(`n${i}-${j}`, 1)));
  const many = await all(a, A);
  check('much training comes back in pages, each record exactly once', many.length === 1203 && new Set(many.map(x => x.id)).size === 1203);
  await send(a, A, Array.from({ length: 5 }, (_, i) => ({ k: 'photos', id: `ph${i}`, t: 1, d: JSON.stringify({ id: `ph${i}`, data: 'y'.repeat(300000) }) })));
  const rev = (await (await get(a, A)).json()).rev, page = await (await get(a, A, `${rev - 1}.~.`)).json();
  check('photos come one or two at a time', page.more && page.records.length === 1);
  check('only what is new is sent', (await (await get(a, A, `${rev}.~.`)).json()).records.length === 0);
  await send(b, B, [{ k: 'sessions', id: 's1', t: 1, d: JSON.stringify({ id: 's1', start: '2026-12-31T20:00', entries: [], secret: 'my note' }) }, run('old', 4, 1, '2026-11-30T06:00')]);
  const seen = await (await owner.call('/api/people?month=2026-12')).json(), pb = seen.people.find(p => p.email === 'person32@example.com');
  check('People: last used, sessions and runs of the month; nothing of the content', pb.sessions === 1 && pb.runs === 1 && Math.abs(pb.seen - Date.now()) < 60000 && !/my note|start|distKm/.test(JSON.stringify(seen)) && Object.keys(pb).sort().join() === 'email,joined,owner,runs,seen,sessions');
  check('usage is only for the owner', (await a.call('/api/people?month=2026-12')).status === 403);
  await owner.call('/api/people', 'DELETE', { email: 'person32@example.com' });
  check('removed: the phone is refused at once', (await get(b, B)).status === 401 && (await send(b, B, [run('x', 1)])).status === 401);
  await srv.worker.scheduled({}, srv.env);
  check('removed: the training is kept for 30 days, and comes back when invited again', rows('SELECT COUNT(*) AS n FROM records WHERE user_id = ?', B)[0].n === 3);
  await owner.call('/api/people', 'POST', { email: 'person32@example.com' }); await b.signIn(person(32));
  check('invited again: the same account with its training', await idOf(b) === B && (await all(b, B)).length === 3 && rows('SELECT removed FROM store WHERE user_id = ?', B)[0].removed === null);
  await owner.call('/api/people', 'DELETE', { email: 'person32@example.com' });
  db.prepare('UPDATE store SET removed = ? WHERE user_id = ?').run(Date.now() - 31 * 86400000, B); await srv.worker.scheduled({}, srv.env);
  check('after 30 days it is deleted for good, and nobody else loses anything', rows('SELECT COUNT(*) AS n FROM records WHERE user_id = ?', B)[0].n === 0 && rows('SELECT COUNT(*) AS n FROM users WHERE id = ?', B)[0].n === 0 && (await all(a, A)).length === 1208);
}

// Two phones of one person, in a real browser with the real worker.
async function syncPhones(browser, cloud, URL, errors) {
  section('Saving to the account: two phones');
  const raw = cloud.env.DB.raw, live = k => raw.prepare("SELECT COUNT(*) AS n FROM records r JOIN users u ON u.id = r.user_id WHERE u.email = 'two@example.com' AND kind = ? AND data IS NOT NULL").get(k).n;
  raw.prepare("INSERT INTO invites (key, email, created) VALUES ('two@example.com', 'two@example.com', 1)").run();
  const me = { sub: 'google-two', email: 'two@example.com' };
  const open = async name => {
    const c = await browser.newContext({ viewport: { width: 390, height: 800 }, acceptDownloads: true }), p = await c.newPage(); p.setDefaultTimeout(8000); await c.addInitScript(() => { window.__dlgManual = true; });
    p.on('pageerror', e => errors.push(`${name}: ${e.message}`)); p.on('console', m => { if (m.type() === 'error' && !loginAnswer(m)) errors.push(`${name}: ${m.text()}`); });
    return { c, p, in: async () => { cloud.who = me; await p.goto(URL); await p.click('.google'); await p.waitForSelector('.week'); } };
  };
  const ok = async p => { await p.click('.dlg [data-ok]'); await p.waitForFunction(() => !document.querySelector('.dlg')); };
  const sync = p => p.evaluate(() => import('./js/sync.js').then(async m => { do await m.syncNow(); while (m.saved.waiting && navigator.onLine); return m.saved.waiting; }));
  const store = (p, s) => p.evaluate(n => import('./js/db.js').then(m => m.db.all(n)), s), sorted = l => JSON.stringify([...l].sort((x, y) => (x.id < y.id ? -1 : 1)));
  const weigh = async (p, kg) => { await p.goto(`${URL}#/body`); await p.fill('#bwKg', kg); await p.click('[data-act=saveBw]'); await p.waitForSelector('.bwv'); };
  const more = async p => { await p.goto(`${URL}#/more`); await p.waitForSelector('#saved'); return p.locator('#saved .big').innerText(); };
  const one = await open('phone 1'); await one.in();
  // A backup of the old app, made here with fake data: the owner's move.
  const day = d => { const x = new Date(Date.now() - d * 86400000); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  const px = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const backup = { app: 'lift-run-journey', version: 1, exportedAt: new Date().toISOString(), data: { exercises: await store(one.p, 'exercises'), meta: [{ id: 'migrations', value: ['goblet-single-db', 'multi-press-off'] }], races: [], activities: [], bodyweight: [{ id: 'b1', date: day(3), kg: 70 }], photos: [{ id: 's1', data: px }, ...[2, 3, 4].map(i => ({ id: `s${i}`, data: `data:image/jpeg;base64,${'A'.repeat(300000)}` }))], runs: Array.from({ length: 30 }, (_, i) => ({ id: `r${i}`, date: `${day(i * 3)}T06:00`, type: 'Easy', distKm: 5, durSec: 1800 })) } };
  backup.data.sessions = Array.from({ length: 220 }, (_, i) => ({ id: `s${i}`, start: `${day(i + 1)}T18:00`, end: `${day(i + 1)}T19:00`, status: 'done', location: 'Home', entries: [{ exId: backup.data.exercises[i % 9].id, order: 0, sets: [{ w: 20, r: 10, rir: 2 }] }] }));
  await one.p.goto(`${URL}#/more`); await one.p.waitForSelector('#restoreFile', { state: 'attached' });
  check('Cloudflare: no backup buttons on top of More, "Save a copy" and Restore stay', await one.p.locator('#saved button').count() === 0 && await one.p.locator('.row:has-text("Save a copy")').count() === 1 && await one.p.locator('#restoreFile').count() === 1);
  await one.p.setInputFiles('#restoreFile', { name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) });
  check('Restore says it replaces what is in the account', /ALL data in your account/.test(await one.p.locator('.dlg').innerText())); await ok(one.p); await one.p.waitForSelector('.toast:has-text("Backup restored")');
  check('the move: a restored backup goes to the account by itself', await sync(one.p) === 0 && live('sessions') === 220 && live('runs') === 30 && live('photos') === 4 && live('bodyweight') === 1);
  check('More says so', await more(one.p) === 'Everything is saved');
  const two = await open('phone 2');
  cloud.slow = 300;
  cloud.who = me; await two.p.goto(URL); await two.p.click('.google'); await two.p.waitForSelector('.arrive');
  check('a new phone: Welcome back, with what is coming', /Welcome back\s+220 sessions · 30 runs$/.test((await two.p.locator('.arrive').innerText()).trim()) && await two.p.locator('.arrive .load').count() === 1 && await two.p.locator('.tabbar').count() === 0);
  await two.p.waitForSelector('.week'); cloud.slow = 0; await sync(two.p);
  const same = []; for (const s of ['exercises', 'sessions', 'runs', 'photos', 'bodyweight', 'races', 'activities']) same.push(sorted(await store(one.p, s)) === sorted(await store(two.p, s)));
  check('and then it holds exactly the same training', same.every(Boolean), same.join());
  const before = raw.prepare('SELECT MAX(rev) AS r FROM store').get().r; await two.p.reload(); await two.p.waitForSelector('.week'); await sync(two.p); await one.p.reload(); await sync(one.p);
  check('opening the app again sends nothing', raw.prepare('SELECT MAX(rev) AS r FROM store').get().r === before);
  await one.c.setOffline(true); await weigh(one.p, '71.5'); await weigh(one.p, '72.5');
  check('offline: More counts what waits, in amber only after a week', /^\d+ waiting$/.test(await more(one.p)) && await one.p.locator('#saved.due').count() === 0 && await one.p.locator('.tabbar .dot').count() === 0);
  await one.p.locator('button:has-text("Sign out")').click(); await one.p.waitForSelector('.dlg');
  check('offline: Sign out waits until everything is saved', /not saved yet/.test(await one.p.locator('.dlg').innerText())); await ok(one.p);
  await one.p.evaluate(() => { const n = Date.now; Date.now = () => n() + 8 * 86400000; }); await one.p.goto(`${URL}#/history`); await more(one.p);
  check('stuck for a week: amber, and the dot on More', await one.p.locator('#saved.due').count() === 1 && await one.p.locator('.tabbar .dot').count() === 1);
  await one.p.reload(); const n0 = live('bodyweight'), mine = await store(one.p, 'bodyweight');
  await one.c.setOffline(false); for (let i = 0; i < 80 && !raw.prepare("SELECT 1 FROM records WHERE kind = 'bodyweight' AND data LIKE '%72.5%'").get(); i++) await one.p.waitForTimeout(100);
  check('back online: saved by itself, exactly once', live('bodyweight') === mine.length && live('bodyweight') > n0 - 1 && raw.prepare("SELECT data FROM records WHERE kind = 'bodyweight'").all().filter(r => r.data?.includes('72.5')).length === 1);
  await two.p.goto(`${URL}#/history`); await sync(two.p);
  check('the other phone gets it', sorted(await store(two.p, 'bodyweight')) === sorted(await store(one.p, 'bodyweight')));
  // v5.6: a plan waiting on one phone, and the program replaced on the other. Start did nothing and Back was stuck (owner, 31 Dec 2026).
  const program = async days => { await one.p.goto(`${URL}#/program`); if (await one.p.locator('[data-act=progEdit]').count()) await one.p.click('[data-act=progEdit]'); await one.p.click(`[data-act=pf][data-k=days][data-v="${days}"]`); await one.p.locator('button.primary').last().click(); await one.p.waitForSelector('.progseg'); await sync(one.p); await sync(two.p); };
  const start = async () => { await two.p.click('[data-act=newPlan]'); await two.p.waitForSelector('.dayhead'); return two.p.locator('.dayhead .lead').innerText(); }, home = async () => { await two.p.goBack(); await two.p.waitForSelector('.week'); };
  await two.p.goto('about:blank'); await two.p.goto(URL); await two.p.waitForSelector('.week'); await program(4);
  check('a program made on one phone: Start on the other one opens it', /^Program #1/.test(await start()));
  await two.p.click('[data-act=openDaySheet]'); await two.p.click('.sheet [data-act=pickDay][data-i="3"]'); await two.p.waitForFunction(() => /^Program #4/.test(document.querySelector('.dayhead .lead')?.textContent)); await home();
  await program(2);
  check('replaced on the other phone by one with fewer days: Start opens the new program', /^Program #1/.test(await start()) && await two.p.locator('.ex2').count() >= 4); await home();
  await two.p.evaluate(() => import('./js/db.js').then(m => m.db.setMeta('draft', { location: 'Home', sleep: 7, exIds: [], program: { day: 5, dayIds: [] } }))); await two.p.reload(); await two.p.waitForSelector('.week');
  check('a saved plan for a day that is not there: today\'s day instead, and Back works', /^Program #1/.test(await start()) && await two.p.locator('.ex2').count() >= 4); await home();
  const bad = await two.c.newPage(); await bad.goto(URL); await bad.waitForSelector('.week'); await bad.evaluate(() => { window.__m = Array.prototype.sort; Array.prototype.sort = () => { throw new Error('made up'); }; document.querySelector('[data-act=newPlan]').click(); Array.prototype.sort = window.__m; });
  const said = await bad.locator('main').innerText(); await bad.goBack(); await bad.waitForSelector('.week');
  check('a page that fails says so, with the tabs, and Back leaves it', /This page did not open/.test(said) && /made up · v/.test(said) && await bad.locator('.tabbar').count() === 1); await bad.close();
  await one.p.goto(`${URL}#/more`); await two.p.goto(`${URL}#/history`);
  // v5.7: a session finished on one phone does not stand open on the other.
  const openS = s => put0(one.p, s); const put0 = (p, o) => p.evaluate(o => import('./js/db.js').then(m => m.db.put('sessions', o)), o);
  { const o = { id: 'live1', start: `${day(0)}T00:01`, end: null, status: 'active', source: 'app', location: 'Gym', entries: [{ exId: backup.data.exercises[0].id, order: 0, rest: 120, sets: [{ w: 20, r: 10, doneAt: `${day(0)}T00:02`, drop: [] }, { drop: [] }] }] };
    await openS(o); await sync(one.p); await sync(two.p); await two.p.goto(`${URL}#/workout/live1`); await two.p.waitForSelector('[data-act=finish]');
    await openS({ ...o, status: 'done', end: `${day(0)}T00:30` }); await sync(one.p); await sync(two.p); await two.p.waitForTimeout(150);
    check('finished on one phone: the other one leaves the open session', /#\/session\/live1$/.test(two.p.url()) && await two.p.locator('[data-act=finish]').count() === 0, two.p.url());
    await one.p.evaluate(() => import('./js/db.js').then(m => m.db.del('sessions', 'live1'))); await sync(one.p); await sync(two.p); await two.p.goto(`${URL}#/history`); }
  // The same run changed on both, offline: the later change wins on both.
  const put = (p, id, km) => p.evaluate(([i, k]) => import('./js/db.js').then(async m => { const o = await m.db.get('runs', i); await m.db.put('runs', { ...o, distKm: k }); }), [id, km]);
  await one.c.setOffline(true); await two.c.setOffline(true); await put(one.p, 'r1', 11); await one.p.waitForTimeout(20); await put(two.p, 'r1', 12); await two.p.evaluate(() => import('./js/db.js').then(m => m.db.del('runs', 'r2')));
  await two.c.setOffline(false); await sync(two.p); await one.c.setOffline(false); await sync(one.p); await sync(two.p);
  const r1 = async p => (await store(p, 'runs')).find(r => r.id === 'r1').distKm;
  check('changed on both phones: the later change wins, also when the other one arrives last', await r1(one.p) === 12 && await r1(two.p) === 12);
  await one.c.setOffline(true); await two.c.setOffline(true); await put(one.p, 'r5', 21); await one.p.waitForTimeout(20); await put(two.p, 'r5', 22);
  await one.c.setOffline(false); await sync(one.p); await two.c.setOffline(false); await sync(two.p); await sync(one.p);
  const r5 = async p => (await store(p, 'runs')).find(r => r.id === 'r5').distKm;
  check('and also when the later one arrives last', await r5(one.p) === 22 && await r5(two.p) === 22);
  check('deleted on one phone: gone on the other and in the account', !(await store(one.p, 'runs')).some(r => r.id === 'r2') && live('runs') === 29);
  // The server gives broken or hostile records: the app stays whole.
  const uid = raw.prepare("SELECT id FROM users WHERE email = 'two@example.com'").get().id;
  raw.prepare('UPDATE store SET rev = rev + 1 WHERE user_id = ?').run(uid);
  const rev = raw.prepare('SELECT rev FROM store WHERE user_id = ?').get(uid).rev, evil = raw.prepare('INSERT INTO records (user_id, kind, id, rev, t, size, data) VALUES (?, ?, ?, ?, 1, 1, ?)');
  evil.run(uid, 'runs', 'bad1', rev, '{"id":"bad1","date":"<img src=x onerror=alert(1)>","distKm":1}'); evil.run(uid, 'sessions', 'bad2', rev, '{"id":"bad2","start":"2026-12-01T10:00","entries":"x"}'); evil.run(uid, 'photos', 'bad3', rev, '{"id":"bad3","data":"https://evil.test/x.png"}'); evil.run(uid, 'runs', 'bad4', rev, '{nope');
  await sync(two.p); check('a damaged record from the server is left out', !(await Promise.all(['runs', 'sessions', 'photos'].map(s => store(two.p, s)))).flat().some(x => /^bad/.test(x.id))); raw.exec("DELETE FROM records WHERE id LIKE 'bad%'");
  // A login of another account in the same browser while the app is open: nothing of this phone may go there.
  raw.prepare("INSERT INTO invites (key, email, created) VALUES ('three@example.com', 'three@example.com', 1)").run();
  cloud.who = { sub: 'google-three', email: 'three@example.com' }; const t = await one.c.newPage(); await t.route('**/js/app.js', r => r.abort()); await t.goto(`${URL}api/login`); await t.close();
  await put(one.p, 'r3', 33); await one.p.evaluate(() => import('./js/sync.js').then(m => m.syncNow())); await one.p.waitForTimeout(400);
  check('another account signed in on this phone: none of the training goes there', raw.prepare("SELECT COUNT(*) AS n FROM records r JOIN users u ON u.id = r.user_id WHERE u.email = 'three@example.com'").get().n === 0);
  await two.p.goto('about:blank'); await one.p.goto('about:blank');
  // Training on the phone and in the account: the person chooses, the other one is downloaded first.
  const three = await open('phone 3'); await three.p.goto(URL); await three.p.waitForSelector('.login');
  await three.p.evaluate(() => import('./js/db.js').then(m => m.db.put('runs', { id: 'own', date: '2026-12-20T06:00', type: 'Easy', distKm: 9, durSec: 3000 })));
  cloud.who = me; await three.p.click('.google'); await three.p.waitForSelector('.pickone');
  check('both have training: nothing is replaced before the person chooses', live('runs') === 29 && (await store(three.p, 'runs')).length === 1 && /220 sessions · 29 runs/.test(await three.p.locator('main').innerText()));
  const [dl] = await Promise.all([three.p.waitForEvent('download'), three.p.click('.pickone:has-text("Your account")').then(() => ok(three.p))]);
  check('and what is replaced is downloaded first', JSON.parse(fs.readFileSync(await dl.path(), 'utf8')).data.runs.some(r => r.id === 'own'));
  await three.p.waitForSelector('.week'); await sync(three.p);
  check('then the phone holds the training of the account', (await store(three.p, 'runs')).length === 29 && (await store(three.p, 'sessions')).length === 220 && live('runs') === 29);
  // An account with only an own exercise, then a phone that already has training.
  raw.prepare("INSERT INTO invites (key, email, created) VALUES ('four@example.com', 'four@example.com', 1)").run();
  const f1 = await open('phone 4'), f2 = await open('phone 5'), f3 = await open('phone 6'), my = { sub: 'google-four', email: 'four@example.com' };
  cloud.who = my; await f1.p.goto(URL); await f1.p.click('.google'); await f1.p.waitForSelector('.week');
  await f1.p.evaluate(() => import('./js/db.js').then(async m => { const e = (await m.db.all('exercises'))[0]; await m.db.put('exercises', { ...e, id: 'mine', name: 'My own lift' }); })); await sync(f1.p);
  await f2.p.goto(URL); await f2.p.click('.google'); await f2.p.waitForSelector('.week'); await sync(f2.p);
  const ex1 = await store(f1.p, 'exercises');
  check('an account with only an own exercise: a new phone takes it over, nothing is lost', sorted(ex1) === sorted(await store(f2.p, 'exercises')) && ex1.some(e => e.id === 'mine'));
  await f3.p.goto(URL); await f3.p.waitForSelector('.login'); await f3.p.evaluate(() => import('./js/db.js').then(m => m.db.put('runs', { id: 'own', date: '2026-12-20T06:00', type: 'Easy', distKm: 9, durSec: 3000 })));
  await f3.p.click('.google'); await f3.p.waitForSelector('.week'); await sync(f3.p); await sync(f1.p); await sync(f1.p);
  const e3 = await store(f3.p, 'exercises'), dup = e3.map(e => e.name).filter((x, i, l) => l.indexOf(x) !== i);
  check('a phone with training joins it without a question: both keep everything, no exercise twice', e3.some(e => e.id === 'mine') && !dup.length && sorted(await store(f1.p, 'exercises')) === sorted(e3) && (await store(f1.p, 'runs')).some(r => r.id === 'own'), dup.slice(0, 3).join());
  for (const x of [f1, f2, f3]) await x.c.close();
  const wide = await three.p.evaluate(() => document.documentElement.scrollWidth); check('no sideways scroll', wide <= 390);
  for (const x of [one, two, three]) await x.c.close();
}

async function loginPages(browser, srv, URL, errors) {
  // The login in a real browser: the real worker, a local database.
  const cloud = srv.cloud = await cloudServer(), lc = await browser.newContext({ viewport: { width: 390, height: 800 } }), l = await lc.newPage();
  l.on('pageerror', e => errors.push(`login: ${e.message}`)); l.on('console', m => { if (m.type() === 'error' && !loginAnswer(m)) errors.push(`login: ${m.text()}`); });
  cloud.who = person(9);
  const text = () => l.locator('main').innerText(), press = async () => { await l.click('.google'); await l.waitForLoadState(); };
  const inv = (m, email) => cloud.env.DB.raw.prepare(m === 'add' ? 'INSERT INTO invites (key, email, created) VALUES (?1, ?1, 1)' : 'DELETE FROM invites WHERE key = ?1').run(email);
  await l.goto(URL); await l.waitForSelector('.login');
  check('Cloudflare: the app opens on the login, without tabs', /Continue with Google/.test(await text()) && await l.locator('.tabbar').count() === 0);
  for (const h of ['#/more', '#/history', '#/people', '#/workout/x']) { await l.goto(URL + h); await l.waitForTimeout(60); check(`not signed in: ${h} shows the login`, await l.locator('.login').count() === 1 && await l.locator('.tabbar').count() === 0); }
  await l.goto('about:blank'); await l.goto(`${URL}#/login/constructor`); await l.waitForSelector('.login .note');
  check('an invented answer in the address shows only the plain message', /Sign-in did not work/.test(await text()) && !/function|native/.test(await text()));
  await l.goto('about:blank');
  await l.goto(URL); await l.click('.login a'); await l.waitForSelector('.privacy');
  check('Privacy opens from the login, in calm words, and Back returns', /No ads\. No tracking\. No selling\./.test(await text())); await l.click('.back'); await l.waitForSelector('.login');
  await l.waitForTimeout(5400);
  check('the tagline rolls once and stops on both sentences', await l.evaluate(() => { const e = document.querySelector('.login .tag'), b = e.querySelectorAll('b'); return b[2].textContent === 'Every set. Every kilometer.' && Math.abs(b[2].getBoundingClientRect().top - e.getBoundingClientRect().top) < 1; }));
  check('login fits the screen without scrolling', await l.evaluate(() => document.documentElement.scrollHeight <= innerHeight));
  await press(); await l.waitForSelector('.login .note');
  check('not invited: said plainly, still on the login', /not on the list yet/.test(await text()));
  inv('add', 'person9@example.com');
  await press(); await l.waitForSelector('.week');
  check('invited: Google, then straight into the app', await l.locator('.tabbar').count() === 1);
  await l.click('.tabbar a:has-text("More")'); await l.waitForSelector('.vline');
  check('More shows who is signed in; People is not there for others', /person9@example\.com/.test(await text()) && /Sign out/.test(await text()) && !/People/.test(await text()));
  await l.goto(`${URL}#/people`); await l.waitForTimeout(100);
  check('#/people typed by hand: nothing to see', /Only the owner/.test(await text()) && await l.locator('#inviteEmail').count() === 0);
  await l.goto(`${URL}#/body`); await l.fill('#bwKg', '71.5'); await l.click('[data-act=saveBw]'); await l.waitForSelector('.bwv');
  const swOn = await l.evaluate(() => navigator.serviceWorker.ready.then(() => true)); await lc.setOffline(true); await l.goto(URL); await l.waitForSelector('.week');
  check('signed in once: the app opens without internet', swOn && await l.locator('.tabbar').count() === 1); await lc.setOffline(false);
  const g = await lc.newPage(), gate = await g.goto(`${URL}cdn-cgi/access/authorized`); await g.close();
  check('Cloudflare\'s own pages (/cdn-cgi/) are never answered with the saved app', gate.status() === 404 && !gate.fromServiceWorker());
  inv('del', 'person9@example.com'); await l.goto(`${URL}#/more`); await l.reload(); await l.waitForSelector('text=Login ended');
  check('login ended: the app stays open with its data and offers "Sign in again"', /Sign in again/.test(await text()) && await l.locator('.bk').count() === 1);
  inv('add', 'person8@example.com'); cloud.who = person(8); await l.click('button:has-text("Sign in again")'); await l.waitForSelector('.dlg');
  check('another account on this phone is refused; the data stays with its owner', /training of another account/.test(await l.locator('.dlg').innerText()) && await l.evaluate(() => JSON.parse(localStorage.getItem('lrj-account')).email) === 'person9@example.com' && cloud.env.DB.raw.prepare('SELECT COUNT(*) AS n FROM devices d JOIN users u ON u.id = d.user_id WHERE u.sub = ?').get('google-8').n === 0);
  await l.click('.dlg [data-ok]'); await l.waitForFunction(() => !document.querySelector('.dlg'));
  inv('add', 'person9@example.com'); cloud.who = person(9); await l.click('.tabbar a:has-text("More")'); await l.click('button:has-text("Sign in again")'); await l.waitForSelector('.week'); await l.waitForTimeout(150);
  await l.click('.tabbar a:has-text("More")'); await l.waitForSelector('text=Signed in');
  await l.click('button:has-text("Sign out")'); await l.waitForSelector('.dlg'); await l.click('.dlg [data-ok]'); await l.waitForSelector('.login');
  check('Sign out closes the app and ends the login on the server', cloud.env.DB.raw.prepare('SELECT COUNT(*) AS n FROM devices').get().n === 0);
  await l.reload(); await l.waitForSelector('.login'); await press(); await l.waitForSelector('.week'); await l.goto(`${URL}#/body`);
  check('signing in again: the training is still there', /71\.5/.test(await text()));
  const oc = await browser.newContext({ viewport: { width: 390, height: 800 } }), o = await oc.newPage();
  o.on('pageerror', e => errors.push(`owner: ${e.message}`));
  await oc.addInitScript(() => { window.__shared = null; navigator.share = async x => { window.__shared = x; }; });
  cloud.who = person(0, OWNER);
  await o.goto(URL); await o.waitForSelector('.login'); await o.click('.google'); await o.waitForSelector('.week');
  await o.click('.tabbar a:has-text("More")'); await o.click('.row:has-text("People")'); await o.waitForSelector('.mail');
  const rows = () => o.locator('.list .row').allInnerTexts();
  await o.fill('#inviteEmail', 'not an email'); await o.click('[data-act=invite]'); await o.waitForSelector('.toast');
  check('People: a wrong address is refused and stays in the field', /does not look like/.test(await o.locator('.toast').last().innerText()) && await o.inputValue('#inviteEmail') === 'not an email');
  await o.fill('#inviteEmail', 'New.Person@example.com'); await o.click('[data-act=invite]'); await o.waitForSelector('.mail:has-text("new.person")');
  check('People: the owner adds a person', (await rows()).some(x => /new\.person@example\.com\s+Not signed in yet/.test(x)) && (await rows()).some(x => /the\.owner@gmail\.com\s+You/.test(x)));
  await o.click('[data-act=sendLink]');
  check('People: Send the link shares only the address of the app', await o.evaluate(() => window.__shared.url === `${location.origin}/` && !/@/.test(JSON.stringify(window.__shared))));
  await o.click('[aria-label="Remove new.person@example.com"]'); await o.waitForSelector('.dlg'); await o.click('.dlg [data-ok]'); await o.waitForFunction(() => !document.body.innerText.includes('new.person'));
  check('People: the owner removes a person; the owner has no Remove button', cloud.env.DB.raw.prepare('SELECT COUNT(*) AS n FROM invites WHERE key = ?').get('new.person@example.com').n === 0 && await o.locator('[aria-label*="the.owner"]').count() === 0);
  const badge = []; for (const h of ['#/people', '#/more', '#/privacy']) { await o.goto(URL + h); await o.waitForTimeout(150); badge.push(await o.evaluate(() => document.documentElement.scrollWidth)); }
  check('login pages: nothing is wider than the screen', badge.every(w => w <= 390), badge.join());
  await lc.close(); await oc.close();
  await syncPhones(browser, cloud, URL, errors);
  delete srv.cloud;
}

async function browserTests() {
  const { chromium } = loadPlaywright();
  const srv = await startServer();
  const URL = `http://127.0.0.1:${srv.address().port}/`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lrj-test-'));
  const csvPath = path.join(tmp, 'hevy.csv');
  fs.writeFileSync(csvPath, sampleHevyCsv());
  const browser = await chromium.launch();
  // The app uses its own styled dialogs (no browser confirm/alert). Record each one's text and press OK,
  // like the old "accept" handler, unless a test sets window.__dlgManual to answer it itself. Every context gets this.
  const AUTO_DIALOGS = () => {
    window.__dialogs = [];
    new MutationObserver(() => {
      const d = document.querySelector('.dlg:not([data-seen])');
      if (!d) return;
      d.setAttribute('data-seen', '1');
      window.__dialogs.push(d.innerText);
      if (!window.__dlgManual) setTimeout(() => { const b = d.querySelector('[data-ok]'); if (b) b.click(); }, 30);
    }).observe(document, { childList: true, subtree: true });
  };
  const plainContext = browser.newContext.bind(browser);
  browser.newContext = async o => { const c = await plainContext(o); await c.addInitScript(AUTO_DIALOGS); return c; };
  const ctx = await browser.newContext({ viewport: { width: 400, height: 860 }, acceptDownloads: true });
  const p = await ctx.newPage();
  p.setDefaultTimeout(10000);
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));
  p.on('console', m => { if (m.type() === 'error' && !loginAnswer(m)) errors.push(m.text()); });
  const dialogs = [];
  p.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
  const offsite = [], fontsLoaded = new Set();
  ctx.on('request', r => { const u = r.url(); if (!u.startsWith(URL) && !u.startsWith('data:') && !u.startsWith('blob:')) offsite.push(u); if (/\.woff2$/.test(u)) fontsLoaded.add(u.slice(URL.length)); });
  const where = async () => { await p.waitForTimeout(250); const u = p.url(); return u.startsWith(URL) ? '#' + (u.split('#')[1] || '/') : 'LEFT APP'; };
  const back = async () => { await p.goBack().catch(() => {}); return where(); };
  const tab = name => p.click(`.tabbar a:has-text("${name}")`);
  // A big test photo (2400 × 1800 PNG), drawn in the page, to check that photos are shrunk before saving.
  const testPhoto = async () => ({ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from((await p.evaluate(() => { const c = document.createElement('canvas'); c.width = 2400; c.height = 1800; const g = c.getContext('2d'); for (let i = 0; i < 60; i++) { g.fillStyle = `hsl(${i * 6},60%,${30 + (i % 5) * 8}%)`; g.fillRect((i * 97) % 2400, (i * 53) % 1800, 400, 300); } return c.toDataURL('image/png'); })).split(',')[1], 'base64') });
  // The line after Finish must have no box and must not be cut off, for every kind (best / good / done).
  const ackLooksRight = () => p.evaluate(() => { const b = document.querySelector('.done1 h1'); if (!b) return 'missing'; const cs = getComputedStyle(b); return cs.backgroundColor === 'rgba(0, 0, 0, 0)' && cs.borderTopWidth === '0px' && b.scrollWidth <= b.clientWidth + 1 && b.getBoundingClientRect().right <= innerWidth ? 'ok' : `bg ${cs.backgroundColor} w ${b.clientWidth}/${b.scrollWidth}`; });
  const ackText = async pg => (await pg.locator('.done1 h1').innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
  // Session screen: one row per exercise, the current one open. Opens exercise i if it is folded and returns its card.
  const openEx = async (pg, i) => {
    const row = pg.locator(`.exrow[data-e="${i}"]`);
    if (await row.count()) await row.click();
    return pg.locator('section.exopen').filter({ has: pg.locator(`[data-act=exOpen][data-e="${i}"]`) });
  };

  try {
    await p.goto('about:blank');
    await p.goto(URL); await p.waitForSelector('.week');

    section('Home');
    check('Home: logo and name at the top, the week number is the largest thing on the page', await p.evaluate(() => { const n = document.querySelector('.week .hero-n'), b = document.querySelector('.brandrow'); const max = Math.max(...[...document.querySelectorAll('main *')].map(e => parseFloat(getComputedStyle(e).fontSize))); return !!b.querySelector('svg') && /Lift Run Journey/.test(b.textContent) && b.getBoundingClientRect().bottom <= n.getBoundingClientRect().top && parseFloat(getComputedStyle(n).fontSize) === max; }));
    check('daily line shown', (await p.locator('.quote').innerText()).length > 5);
    await p.click('.week .pc >> nth=0');
    check('Home: motion belongs to the first drawing only, a tap redraws it still', await p.evaluate(() => !document.querySelector('main').classList.contains('fresh') && !document.querySelector('main').classList.contains('page')));
    await p.click('.week .pc >> nth=0');
    const btns = (await p.locator('.cta button').allInnerTexts()).map(t => t.replace(/\s+/g, ' ').trim());
    const colors = await p.evaluate(() => { const v = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim().toLowerCase(); return { run: v('--run'), home: v('--home'), gym: v('--gym'), off: v('--off'), accent: v('--accent'), btn: getComputedStyle(document.querySelector('.cta .r b')).color }; });
    check('colour rule: green lift, blue run, places have no colour of their own', colors.run === '#6ea8fe' && colors.accent === '#5fd0a6' && !colors.home && !colors.gym && !colors.off, JSON.stringify(colors));
    check('Run button text is blue', colors.btn === 'rgb(110, 168, 254)', colors.btn);
    const sel = await p.evaluate(() => ({ text: getComputedStyle(document.querySelector('.weekline b')).userSelect, body: getComputedStyle(document.body).userSelect }));
    check('tapping text does not select it (no Touch to Search pop-up)', sel.text === 'none' && sel.body === 'none', JSON.stringify(sel));
    check('Home: no "last 30 days" line, so the top stays calm', !/last 30 days/.test(await p.locator('main').innerText()));
    check('Home hero: working sets this week, with a Mon–Sun strip', /^working sets? this week$/.test(await p.locator('.week .hero-l').innerText()) && /^\d+$/.test(await p.locator('.week .hero-n').innerText()) && await p.locator('.week .pc').count() === 7);
    const font = await p.evaluate(async () => { await document.fonts.ready; return { body: getComputedStyle(document.body).fontFamily, ok: document.fonts.check('16px "Inter Tight"') }; });
    check('Inter Tight font is used (self-hosted)', /^"?Inter Tight/.test(font.body) && font.ok, JSON.stringify(font));
    check('Home buttons: Lift / Run with descriptions', btns[0] === 'Lift Start a session' && btns[1] === 'Run Log a run', btns.join(' | '));

    section('Import from Hevy (fake data)');
    await tab('More'); await p.click('a[href="#/import"]');
    await p.fill('#periods', OFFSHORE_PERIOD);
    await p.setInputFiles('#hevyFile', csvPath);
    await p.waitForSelector('text=Preview');
    const prev = await p.locator('section.card').nth(1).innerText();
    check('preview shows sessions, runs and an Offshore count', /30\s*sessions/.test(prev) && /Offshore [1-9]/.test(prev) && /\d+\s*runs/.test(prev), prev.replace(/\n/g, ' '));
    check('left/right taken from "Kiri beda" notes', /Left\/right sets from notes: [1-9]/.test(prev));
    await p.click('button[data-act=doImport]');
    check('import lands on History', await where() === '#/history');

    await tab('Home');
    const recentRows = await p.locator('.rows .rr').count();
    check('Home Recent shows at most 5 short rows', recentRows > 0 && recentRows <= 5, String(recentRows));
    check('Recent rows: title, place and the amount', (await p.locator('.rows .rr').allInnerTexts()).every(t => /exercises?[\s\S]*\d+ sets?|\d km\b/.test(t)), await p.locator('.rows .rr').first().innerText());
    await p.click('h2 a:has-text("See all")');
    check('"See all" opens History', await where() === '#/history');

    section('Plan and log a session');
    await tab('Home'); await p.click('button[data-act=newPlan]');
    await p.click('button.chip:has-text("Offshore")');
    check('Offshore: no extra note under the sleep question', await p.locator('main .hint', { hasText: /sleep/i }).count() === 0 && await p.locator('text=Sleep last night').count() === 1);
    await p.click('button[data-act=openPicker]');
    const heads = await p.locator('.sheetbody h3').allInnerTexts();
    check('picker shows Recent then A–Z', /RECENT/i.test(heads[0] || '') && heads.some(h => /A–Z/.test(h)), heads.join('|'));
    // names listed under the "Lifts · A–Z" heading only (stop at the next heading)
    const az = await p.evaluate(() => {
      const out = []; let on = false;
      for (const el of document.querySelector('.sheetbody').children) {
        if (el.tagName === 'H3') { on = /^Lifts/i.test(el.textContent); continue; }
        if (on && el.classList.contains('pick')) out.push(el.querySelector('span').textContent);
      }
      return out;
    });
    check('lifts are sorted A–Z', JSON.stringify(az) === JSON.stringify([...az].sort((a, b) => a.localeCompare(b))));
    check('Back closes the picker', await back() === '#/plan' && await p.locator('.modal').count() === 0);
    await p.click('button[data-act=openPicker]');
    for (const n of ['Bench Press (Dumbbell)', 'Concentration Curl']) await p.locator('.pick', { hasText: n }).first().click();
    await p.click('button[data-act=closePicker]');
    const targets = await p.locator('.ex2').allInnerTexts();
    check('targets shown for planned exercises', targets.length === 2 && targets.every(t => /\d kg/.test(t) && /reps/.test(t)), targets.join(' | '));
    await p.click('button:has-text("Start")');
    const bench = await openEx(p, 0), curl = await openEx(p, 1);
    await bench.locator('button.done').nth(0).click(); await p.waitForTimeout(1100);
    await bench.locator('.setrow').nth(1).locator('input').first().fill('99');
    await bench.locator('button.done').nth(1).click();
    check('New best shown right under the set: 99 kg, how much more, and the old record', await bench.locator('.best .v').getAttribute('aria-label').catch(() => '') === '99' && /\+[\d.]+ kg/.test(await bench.locator('.best .g').innerText()) && /^Was [\d.]+ kg/.test(await bench.locator('.best .w').innerText()), await bench.locator('.best').innerText().catch(() => 'none'));
    check('the new best is announced to screen readers (role=status), without a pop-up over the page', await bench.locator('.best[role=status]').count() === 1 && await p.locator('.toast').count() === 0);
    await bench.locator('.rir button.chip', { hasText: /^1$/ }).click();
    await curl.locator('button.done').nth(0).click();
    await curl.locator('button[data-act=addDrop]').first().click();
    const dropInputs = curl.locator('.setrow.drop input');
    check('drop set on a unilateral exercise has kg, R and L', await dropInputs.count() === 3);
    await dropInputs.nth(0).fill('8'); await dropInputs.nth(1).fill('6'); await dropInputs.nth(2).fill('5');
    check('no measured rest under the sets any more', await p.locator('.setmeta .muted').count() === 0);
    await openEx(p, 0); // it folded when the first set of the next exercise was ticked
    const restOf = c => c.locator('[data-act=restOpen] b').innerText();
    check('each exercise has Rest 2:00 by default', await p.locator('[data-act=restOpen]').count() === 2 && await restOf(bench) === '2:00' && await restOf(curl) === '2:00');
    await curl.locator('[data-act=restOpen]').click();
    await curl.locator('.restopen .chip', { hasText: '3:00' }).click();
    check('rest can be changed per exercise', await restOf(curl) === '3:00' && await restOf(bench) === '2:00');
    await bench.locator('[data-act=restOpen]').click();
    await bench.locator('.restopen .chip', { hasText: 'Custom' }).click();
    await bench.locator('input.restin').fill('230');
    await bench.locator('.restopen .chip', { hasText: 'Custom' }).click();
    check('custom rest "230" → 2:30', await restOf(bench) === '2:30', await restOf(bench));
    await bench.locator('.restopen .chip', { hasText: '2:00' }).click();
    check('Back from a session goes Home with a Resume card', await back() === '#/' && await p.locator('.resume').count() === 1);
    await p.click('.resume'); await p.click('button:has-text("Finish")');
    await p.waitForSelector('.musclemap');
    check('summary shows the muscle map without numbers', !/\bsets?\b/.test(await p.locator('.musclemap').textContent()));
    const ack1 = await ackText(p);
    check('line after Finish names the record', /^(Bench Press, up [\d.]+ kg\.|\d personal bests\.)$/.test(ack1), ack1);
    const pb1 = p.locator('.pb1', { hasText: 'Bench Press' });
    check('Personal best after Finish: 99 kg, and what it was', await pb1.locator('.v').getAttribute('aria-label').catch(() => '') === '99' && /^was [\d.]+ kg/.test(await pb1.locator('.w').innerText()), await pb1.innerText().catch(() => 'none'));
    const ackFirst = await ackLooksRight();
    check('line after Finish has no box and is not cut off', ackFirst === 'ok', ackFirst);
    check('line sits above the muscle map', await p.evaluate(() => { const a = document.querySelector('.done1'), m = document.querySelector('.musclemap'); return !!a && !!m && (a.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING) > 0; }));
    check('right after Finish: no Edit, Delete or location, only the result', await p.locator('.sessactions, .sx, [data-name^="sloc:"]').count() === 0 && await p.locator('[data-act=runDone]').count() === 1);
    await p.click('button[data-act=seeSession]'); await p.waitForSelector('.sx');
    const restLines = (await p.locator('.sx .f').allInnerTexts()).map(t => (/Rest [\d:]+/.exec(t) || [''])[0]);
    check('session shows rest per exercise (2:00 and 3:00)', restLines.join('|') === 'Rest 2:00|Rest 3:00', restLines.join('|'));
    check('summary keeps the drop set (R/L)', (await p.locator('main').innerText()).includes('8×R6/L5'));
    const vcols = await p.locator('.sx .hit').evaluateAll(vs => vs.map(v => getComputedStyle(v).color));
    const okCols = await p.evaluate(() => { const c = s => { const d = document.createElement('span'); d.style.color = s; document.body.appendChild(d); const v = getComputedStyle(d).color; d.remove(); return v; }; return [c('var(--accent)'), c('var(--muted)')]; });
    check('target lines are green or grey only (no red/orange)', vcols.length > 0 && vcols.every(x => okCols.includes(x)), vcols.join(','));
    section('Optional photo');
    check('no photo: two small buttons, Take photo and Gallery, no empty space', (await p.locator('.momentbtn').allInnerTexts()).map(t => t.trim()).join('|') === 'Take photo|Gallery' && await p.locator('.momentbtn input[capture=environment]').count() === 1 && await p.locator('.momentbtn input:not([capture])').count() === 1 && await p.locator('.moment').count() === 0);
    check('Delete is labelled "Delete session", apart from Edit sets', (await p.locator('.sessactions .dellink').innerText()) === 'Delete session' && await p.locator('.sessactions .btn').innerText() === 'Edit sets');
    const finishedId = (await where()).split('/')[2];
    await p.locator('input[data-photo-for]').last().setInputFiles( await testPhoto());
    await p.waitForSelector('.moment img');
    const shot = await p.evaluate(() => { const i = document.querySelector('.moment img'); return { src: i.src.slice(0, 23), bytes: Math.round((i.src.length - i.src.indexOf(',') - 1) * 3 / 4), w: i.naturalWidth, h: i.naturalHeight }; });
    check('photo is shrunk on the phone (JPEG, ≤1080 px, small)', shot.src === 'data:image/jpeg;base64,' && Math.max(shot.w, shot.h) === 1080 && shot.bytes < 300000, JSON.stringify(shot));
    check('with a photo: no photo buttons and no Remove next to it', await p.locator('.momentbtn').count() === 0 && !/Take|Gallery|Remove/.test(await p.locator('.moment').innerText()));
    await p.click('.momentimg');
    check('tap the photo → full screen with Take photo, Gallery and Remove', await p.locator('.viewer img').count() === 1 && (await p.locator('.viewer .va').innerText()).replace(/\s+/g, ' ').trim() === 'Take photo Gallery Remove');
    check('Back closes the photo first', (await back()).startsWith('#/session') && await p.locator('.viewer').count() === 0);
    check('Back after Finish goes Home (not to the finished session)', await back() === '#/');
    // A day with missed targets gets "Done. Every session counts." — it must look right too.
    await p.click('button[data-act=newPlan]');
    await p.click('button[data-act=openPicker]'); await p.locator('.pick', { hasText: 'Bench Press (Dumbbell)' }).first().click(); await p.click('button[data-act=closePicker]');
    await p.click('.chip[data-name=location][data-val=Gym]'); await p.click('button:has-text("Start")');
    await p.locator('.exopen .setrow').nth(0).locator('input').nth(1).fill('1');
    await p.locator('.exopen button.done').nth(0).click();
    await p.click('button:has-text("Finish")'); await p.waitForSelector('.musclemap');
    check('missed targets → "Done. Every session counts."', (await ackText(p)) === 'Done. Every session counts.', await ackText(p));
    const ackDone = await ackLooksRight();
    check('"Done" line is not squeezed into a grey box', ackDone === 'ok', ackDone);
    await back();

    section('Exercise history and Progress');
    await tab('History');
    check('History marks the session with a photo by a small camera icon only', await p.locator(`.rows a.rr[href="#/session/${finishedId}"] .cammark`).count() === 1 && await p.locator('.rows img').count() === 0);
    await p.click(`.rows a.rr[href="#/session/${finishedId}"]`);
    check('old session from History has no "after Finish" line', await p.locator('.done1').count() === 0);
    await p.locator('.exname', { hasText: 'Bench Press' }).first().click();
    check('exercise panel opens on Records', (await p.locator('.sheet .seg button.on').innerText()) === 'Records' && await p.locator('table.rec').count() === 1);
    const benchHead = await p.locator('table.rec th').allInnerTexts();
    check('two-handed lift: one Best column', benchHead.map(t => t.toUpperCase()).join('|') === 'REPS|BEST', benchHead.join('|'));
    const readCol = async (i) => (await p.locator(`table.rec tbody tr td:nth-child(${i + 2})`).allInnerTexts()).map(t => parseFloat(t));
    const benchBest = await readCol(0);
    check('records never get heavier as reps go up', benchBest.length > 0 && benchBest.every((v, i) => i === 0 || v <= benchBest[i - 1]), benchBest.join(','));
    await p.click('.sheet .seg button:has-text("History")');
    check('History tab keeps the sessions with location', await p.locator('.hrow .badge').count() > 0);
    check('Back closes the panel', (await back()).startsWith('#/session') && await p.locator('.modal').count() === 0);
    await p.locator('.exname', { hasText: 'Concentration Curl' }).first().click();
    const ccHead = (await p.locator('table.rec th').allInnerTexts()).map(t => t.toUpperCase());
    check('left/right exercise: Right and Left columns', ccHead.join('|') === 'REPS|RIGHT|LEFT', ccHead.join('|'));
    const right = await readCol(0), left = await readCol(1);
    check('each side never gets heavier as reps go up', [right, left].every(c => c.every((v, i) => i === 0 || v <= c[i - 1])));
    check('every row has a value for both sides', right.length > 0 && right.length === left.length && !right.concat(left).some(Number.isNaN), `${right} / ${left}`);
    await back();
    await tab('Home'); await p.click('button[data-act=newPlan]');
    await p.click('button[data-act=openPicker]'); await p.fill('#pickq', 'bencg press');
    check('picker shows "Did you mean" for a typo', await p.locator('h3.dym').count() === 1 && /Bench Press \(/.test(await p.locator('h3.dym ~ .pick').first().innerText()) && /separate history/.test(await p.locator('.sheetbody').innerText()));
    await p.fill('#pickq', 'romanian');
    const pickLabels = await p.locator('.pick span:last-child').allInnerTexts();
    check('picker labels are never a list number', pickLabels.length >= 2 && !pickLabels.some(t => /^\d+$/.test(t.trim())), pickLabels.join(','));
    await p.fill('#pickq', 'crunch');
    await p.locator('.pick', { hasText: /^Crunch/ }).first().click();
    await p.click('button[data-act=closePicker]');
    check('tap an exercise on Plan: Up, Down, Replace, Remove; tap again: closed', await (async () => { const n = p.locator('.exname', { hasText: 'Crunch' }).first(); await n.click(); const t = (await p.locator('.tools.four').allInnerTexts()).map(x => x.trim().split(/\s+/).join(' ')); await p.locator('.exname', { hasText: 'Crunch' }).first().click(); return t.length === 1 && t[0] === 'Up Down Replace Remove' && await p.locator('.tools').count() === 0; })());
    await back(); await tab('History'); await p.locator('.rows a.rr[href*=session]').last().click(); await p.locator('.exname', { hasText: 'Crunch' }).first().click();
    check('reps-only exercise shows its most reps', /Most reps in one set/.test(await p.locator('.sheetbody').innerText()) && /\d+ reps/.test(await p.locator('table.rec').innerText()));
    await back(); await back();
    await tab('Progress');
    check('Progress tabs are Lifting | Running | Overview', (await p.locator('.tabs button').allInnerTexts()).join('|') === 'Lifting|Running|Overview');
    check('Exercise progress comes before the muscle map and sets per week', await p.evaluate(() => { const y = q => document.querySelector(q).getBoundingClientRect().top; return y('.phero') < y('.maphead') && y('.maphead') < y('.weeks'); }));
    await p.click('.selectbtn'); await p.fill('#pickq', 'goblet');
    const found = await p.locator('.pick span:first-child').allInnerTexts();
    check('exercise search filters the A–Z list', found.length === 1 && found[0] === 'Goblet Squat', found.join(','));
    await p.locator('.pick').first().click();
    check('chosen exercise shown', (await p.locator('.selectbtn').innerText()).includes('Goblet Squat'));
    check('Progress opens on Weight, then Est. 1RM', (await p.locator('[data-name=progMetric]').allInnerTexts()).join('|') === 'Weight|Est. 1RM' && (await p.locator('[data-name=progMetric].on').innerText()) === 'Weight');
    check('the big number says "Heaviest so far" in kg', /kg\s+Heaviest so far/.test(await p.locator('.phero').innerText()), await p.locator('.phero').innerText());
    const yTicks = sel => p.locator(sel).evaluateAll(svgs => svgs.flatMap(s => [...s.querySelectorAll('text.ax[x="350"]')].map(t => t.textContent)));
    const liftTicks = await yTicks('.phero ~ .chartbox svg.chart');
    check('Progress Lifting: Y axis shows whole numbers only', liftTicks.length > 0 && liftTicks.every(t => /^-?\d+$/.test(t)), liftTicks.join(','));
    const progRows = await p.locator('a.rs').allInnerTexts();
    check('Recent sessions: up to 5 rows with weight × reps', progRows.length > 0 && progRows.length <= 5 && progRows.every(t => /kg × \d/.test(t)), progRows[0]);
    const chartBox = await p.locator('.chartbox svg.chart').first().boundingBox();
    await p.mouse.click(chartBox.x + chartBox.width - 12, chartBox.y + chartBox.height / 2);
    check('tapping the chart shows the actual weight', /kg × \d/.test(await p.locator('.chartbox.on .read').innerText().catch(() => '')));
    await p.click('.maphead h2');
    check('tapping elsewhere hides it', await p.locator('.chartbox.on').count() === 0 && /^Last: /.test(await p.locator('.chartbox .read').first().innerText()));
    await p.click('[data-name=progMetric][data-val=e1rm]');
    const rmTicks = await yTicks('.phero ~ .chartbox svg.chart');
    check('Est. 1RM: Y axis shows whole numbers only', rmTicks.length > 0 && rmTicks.every(t => /^-?\d+$/.test(t)), rmTicks.join(','));
    check('Est. 1RM still available', /est\. 1RM/.test(await p.locator('svg.chart').first().getAttribute('aria-label')) && /Best estimated 1RM/.test(await p.locator('.phero').innerText()));
    await p.click('[data-name=progMetric][data-val=top]');
    await p.click('.tabs button:has-text("Running")');
    check('pace chart marked "higher is faster"', await p.locator('text=higher is faster').count() === 1);
    check('km per week: 12 weeks, and this week is the big number', await p.locator('.weeks .pc').count() === 12 && /^\d+\.\d\s*km$/.test(await p.locator('.run-theme > .hero-n').innerText()), await p.locator('.run-theme > .hero-n').innerText());
    const weekLbl = await p.locator('.weeks .pc').nth(10).getAttribute('aria-label');
    await p.locator('.weeks .pc').nth(10).click();
    check('tap a week to read its km', weekLbl.endsWith((await p.locator('.weeks .read b').innerText())), `${weekLbl} vs ${await p.locator('.weeks .read').innerText()}`);
    await p.locator('.weeks .pc').nth(10).click();
    const paceTicks = await yTicks('svg.chart[aria-label="min/km"]');
    check('pace axis on round times (whole 5/10/15/30 s steps)', paceTicks.length > 0 && paceTicks.every(t => /:[0-5][05]$/.test(t)), paceTicks.join(','));
    check('Running: the week in numbers and bars, no green anywhere', await p.evaluate(() => [...document.querySelectorAll('.run-theme *')].every(e => { const c = getComputedStyle(e); return ![c.color, c.backgroundColor].includes('rgb(95, 208, 166)'); })));
    check('pace filter: Outdoor | Treadmill | All, Outdoor first', (await p.locator('[data-name=paceView]').allInnerTexts()).join('|') === 'Outdoor|Treadmill|All' && (await p.locator('[data-name=paceView].on').innerText()) === 'Outdoor');
    const paceFills = await p.locator('svg.chart[aria-label="min/km"] circle[data-tip]').evaluateAll(cs => [...new Set(cs.map(c => c.getAttribute('fill') === 'var(--bg)' ? c.getAttribute('stroke') : c.getAttribute('fill')))]);
    check('pace points are running blue, a race is white (no location colours)', paceFills.includes('var(--run)') && paceFills.every(c => ['var(--run)', 'var(--text)'].includes(c)), paceFills.join());
    const outdoorCount = await p.locator('svg.chart[aria-label="min/km"] circle[data-tip]').count();
    await p.click('[data-name=paceView][data-val=all]');
    check('All shows every run', await p.locator('svg.chart[aria-label="min/km"] circle[data-tip]').count() >= outdoorCount && outdoorCount > 0);
    await p.click('[data-name=paceView][data-val=outdoor]');
    const pts = await p.locator('svg.chart[aria-label="min/km"] circle[data-tip]').evaluateAll(cs => cs.map(c => ({ y: +c.getAttribute('cy'), t: c.dataset.tip })));
    const pace = t => { const m = /(\d+):(\d+)\/km/.exec(t); return m ? +m[1] * 60 + +m[2] : 0; };
    const fastest = [...pts].sort((a, b) => pace(a.t) - pace(b.t))[0], highest = [...pts].sort((a, b) => a.y - b.y)[0];
    check('fastest run is plotted highest', fastest && highest && fastest.t === highest.t, `${fastest?.t} vs ${highest?.t}`);

    section('New exercises');
    await tab('Home'); await p.click('button[data-act=newPlan]');
    await p.click('button[data-act=openPicker]'); await p.fill('#pickq', 'seated cable');
    check('Seated Cable Row is in the list', (await p.locator('.pick span:first-child').allInnerTexts()).includes('Seated Cable Row'));
    await p.fill('#pickq', 'chin up');
    check('Chin Up is in the list', (await p.locator('.pick span:first-child').allInnerTexts()).includes('Chin Up'));
    await back(); await back();
    // A phone that had the owner's own "row cable" before this version: it becomes Seated Cable Row, sets kept.
    await p.evaluate(() => new Promise((res, rej) => {
      const r = indexedDB.open('lift-run-journey');
      r.onsuccess = () => {
        const db = r.result, t = db.transaction(['exercises', 'sessions'], 'readwrite');
        const ex = t.objectStore('exercises');
        ex.getAll().onsuccess = ev => {
          const std = ev.target.result.find(e => e.name === 'Seated Cable Row');
          if (std) ex.delete(std.id);
          ex.put({ id: 'own-row', name: 'row cable', kind: 'lift', format: 'wr', equipment: 'dumbbell', step: 1.5, load: 'single', unilateral: false, perSide: false, group: 'back', repMin: 8, repMax: 12, archived: false });
          t.objectStore('sessions').put({ id: 'own-row-s', start: '2026-11-20T06:30', end: '2026-11-20T07:10', location: 'Offshore', sleep: null, status: 'done', source: 'app', entries: [{ exId: 'own-row', order: 0, sets: [{ w: 30, r: 10 }, { w: 30, r: 9 }] }] });
        };
        t.oncomplete = res; t.onerror = rej;
      };
    }));
    await p.reload(); await p.waitForSelector('.week');
    const lib = await p.evaluate(() => new Promise(res => { const r = indexedDB.open('lift-run-journey'); r.onsuccess = () => { r.result.transaction('exercises').objectStore('exercises').getAll().onsuccess = ev => res(ev.target.result); }; }));
    const rows = lib.filter(e => /row cable|seated cable row/i.test(e.name));
    check('"row cable" becomes Seated Cable Row (one exercise, cable, 5 kg steps)', rows.length === 1 && rows[0].id === 'own-row' && rows[0].name === 'Seated Cable Row' && rows[0].equipment === 'cable' && rows[0].step === 5, JSON.stringify(rows.map(e => [e.id, e.name, e.equipment, e.step])));
    await tab('History'); await p.locator('.rows a.rr[href="#/session/own-row-s"]').click();
    await p.click('[data-name=mview][data-val=back]');
    check('its logged sets now count as lats in the muscle map', /Lats/.test(await p.locator('.musclemap').textContent()) && await p.evaluate(() => [...document.querySelectorAll('.musclemap path')].some(x => !['#262d32', '#181d21', 'none'].includes(x.getAttribute('fill')))));
    await back();

    section('Places are labels without colour');
    await tab('History');
    const colourInLists = await p.evaluate(() => [...document.querySelectorAll('main *')].filter(e => /--(home|gym|off)\b|#a48fd0|#d4a35e|#d97c64/i.test(e.getAttribute('style') || '')).length);
    check('History rows: location is grey text, no coloured dots', colourInLists === 0 && await p.locator('.month h2').count() > 0 && await p.evaluate(() => { const g = getComputedStyle(document.querySelector('.rows .rr .t span:last-child')).color; const d = document.createElement('i'); d.style.color = 'var(--muted)'; document.body.append(d); const m = getComputedStyle(d).color; d.remove(); return g === m; }));
    await tab('Home');
    check('Home Recent: no coloured location dots', await p.evaluate(() => [...document.querySelectorAll('main *')].every(e => !/--(home|gym|off)\b/.test(e.getAttribute('style') || ''))));

    section('Run, body weight, navigation');
    await tab('Home'); await p.click('button[data-h="#/run/new"]');
    const saveOff = await p.evaluate(() => { const b = document.querySelector('[data-act=saveRun]'); return { dis: b.disabled, t: b.textContent.trim(), idle: document.querySelector('#rhero').classList.contains('idle') }; });
    check('Log run: Save waits for distance and time ("Add distance and time")', saveOff.dis && saveOff.t === 'Add distance and time' && saveOff.idle, JSON.stringify(saveOff));
    await p.fill('[data-run=distKm]', '4');
    check('Log run: distance alone keeps Save off', await p.evaluate(() => document.querySelector('[data-act=saveRun]').disabled) && (await p.locator('#rdist').innerText()) === '4.00');
    await p.fill('[data-run=durSec]', '3000');
    check('Log run: the hero fills in live (no re-render: the field keeps focus)', (await p.locator('#rtime').innerText()) === '30:00' && await p.evaluate(() => document.activeElement && document.activeElement.dataset.run === 'durSec' && !document.querySelector('[data-act=saveRun]').disabled));
    const dtw = await p.evaluate(() => { const d = document.querySelector('[data-run=date]').getBoundingClientRect().width, g = document.querySelector('.form').getBoundingClientRect().width; return d / g; });
    check('Log run: Date & time has the full width, so the time is not cut off', dtw >= 0.9, dtw.toFixed(2));
    check('fields you type in stay selectable', await p.evaluate(() => getComputedStyle(document.querySelector('[data-run=distKm]')).userSelect) === 'text');
    check('"3000" on the number pad → pace 7:30 /km', (await p.locator('#pace').innerText()) === '7:30');
    check('Log a run uses running blue', await p.evaluate(() => getComputedStyle(document.querySelector('button[data-act=saveRun]')).backgroundColor) === 'rgb(110, 168, 254)');
    await p.click('button:has-text("Save")');
    const runLine = (await p.locator('.runhero h1').innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    check('saved run → summary with a positive line', (await where()).startsWith('#/rundone/') && ['Your longest run yet.', 'Your fastest pace yet.', 'Your longest run this month.', 'Every step matters.'].includes(runLine), runLine);
    check('run summary: distance as the big number, then time and pace, in blue', await p.locator('.runhero .hero-n').getAttribute('aria-label') === '4.00 km' && /30:00[\s\S]*7:30/.test(await p.locator('.stats').innerText()) && await p.evaluate(() => getComputedStyle(document.querySelector('[data-act=runDone]')).backgroundColor) === 'rgb(110, 168, 254)', await p.locator('.stats').innerText());
    check('run summary shows this week by day and the month', await p.locator('.weekrun .pc').count() === 7 && /^\d+(\.\d)? km this week/.test(await p.locator('.weekrun h2').innerText()) && /[A-Z][a-z]+ \d+(\.\d)? km/.test(await p.locator('.weekrun h2 .small').innerText()));
    await p.locator('input[data-photo-for]').last().setInputFiles( await testPhoto()); await p.waitForSelector('.moment img');
    await p.click('.momentimg'); await p.click('.viewer [data-act=removePhoto]'); await p.waitForTimeout(200);
    check('Remove photo (after confirm) brings back the two small buttons', await p.locator('.moment').count() === 0 && await p.locator('.momentbtn').count() === 2);
    const doneUrl = p.url();
    check('Run saved has motion (line, tiles, bars)', await p.evaluate(() => document.getAnimations().length > 0));
    await p.emulateMedia({ reducedMotion: 'reduce' }); await p.reload(); await p.waitForSelector('.runhero');
    check('"Reduce motion" on the phone turns the animations off', await p.evaluate(() => document.getAnimations().length === 0));
    await p.emulateMedia({ reducedMotion: null });
    check('Back from the run summary → Home (not the form)', await back() === '#/');
    await p.click('button[data-h="#/run/new"]');
    await p.fill('[data-run=distKm]', '4'); await p.fill('[data-run=durSec]', '6000');
    check('Log run: no "faster" line when the pace is slower (positive only)', await p.locator('.rhint b').count() === 0);
    await p.fill('[data-run=durSec]', '900');
    check('Log run: "N s/km faster" appears while typing a faster pace', /^\d+ s\/km faster$/.test(await p.locator('.rhint b').innerText().catch(() => '')) && /than your last \d+ easy run/.test(await p.locator('.rhint').innerText()));
    await p.fill('[data-run=distKm]', ''); await p.fill('[data-run=durSec]', '');
    check('Log run: clearing the fields switches Save off again', await p.evaluate(() => document.querySelector('[data-act=saveRun]').disabled));
    await back();
    void doneUrl;
    await tab('More'); await p.click('a[href="#/races"]'); await p.waitForSelector('#rcName');
    await p.fill('#rcName', 'Test 10K'); await p.fill('#rcDate', '2027-06-12'); await p.fill('#rcDist', '10'); await p.click('button[data-act=saveRace]'); await p.waitForTimeout(200);
    await tab('Home');
    check('Home stays clean: no race countdown even with a race planned', await p.locator('.race').count() === 0 && !/days to/.test(await p.locator('main').innerText()));
    await tab('More'); await p.click('a[href="#/body"]');
    await p.fill('#bwKg', '72'); await p.click('button[data-act=saveBw]'); await p.waitForTimeout(200);
    const bwTicks = await yTicks('svg.chart');
    check('body weight: whole numbers on the axis', bwTicks.length > 0 && bwTicks.every(t => /^\d+$/.test(t)), bwTicks.join(','));
    check('body weight page has a chart and the entry', await p.locator('.chart').count() === 1 && (await p.locator('main').innerText()).includes('72 kg'));
    check('Back: Body weight → More → Home', await back() === '#/more' && await back() === '#/');
    await p.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await p.waitForTimeout(100);
    await tab('Progress'); await tab('Home');
    check('Home opens at the top after switching tabs', await p.evaluate(() => window.scrollY) === 0);
    await tab('History');
    while (await p.locator('[data-act=histMore]').count()) await p.click('[data-act=histMore]');
    const row = p.locator('.rows a.rr[href^="#/session"]').nth(8);
    await row.scrollIntoViewIfNeeded(); await p.evaluate(() => window.scrollBy(0, 200)); await p.waitForTimeout(100);
    const y0 = await p.evaluate(() => window.scrollY);
    await row.click({ force: true }); await back(); await p.waitForTimeout(150);
    check('Back to History keeps the scroll position', Math.abs(await p.evaluate(() => window.scrollY) - y0) < 5, `${y0} vs ${await p.evaluate(() => window.scrollY)}`);
    await tab('Home');
    check('Back on Home leaves the app', await back() === 'LEFT APP');
    await p.goForward(); await p.waitForSelector('.week');

    section('Bike and swim (log only)');
    {
      await tab('Home');
      const kmRun = () => p.locator('.weekline').innerText(), kmBefore = await kmRun();
      await p.click('button[data-h="#/run/new"]');
      check('Log: Run · Bike · Swim on a new entry, Run chosen', (await p.locator('.sportseg button').allInnerTexts()).join() === 'Run,Bike,Swim' && (await p.locator('.sportseg button.on').innerText()) === 'Run');
      await p.click('.sportseg button[data-val=bike]');
      const b0 = await p.evaluate(() => { const b = document.querySelector('[data-act=saveRun]'); return { h: document.querySelector('header.top h1').textContent, dis: b.disabled, t: b.textContent.trim(), on: document.querySelector('.chip.on[data-name=rset]')?.textContent, form: document.querySelector('section.form').innerText }; });
      check('Bike: Indoor chosen, Save waits for the time ("Add time")', b0.h === 'Log cardio' && b0.dis && b0.t === 'Add time' && b0.on === 'Indoor', JSON.stringify(b0).slice(0, 200));
      check('Bike: no type, race or sleep question', !/Type|Sleep last night|Race name/.test(b0.form));
      // A day of this week other than today, so the week strip shows the bike day.
      const dayIso = await p.evaluate(() => { const t = new Date(), mon = new Date(t); mon.setDate(t.getDate() - ((t.getDay() + 6) % 7)); const d = t.getDay() === 1 ? new Date(t.getTime() + 6 * 864e5) : mon; const pad = v => String(v).padStart(2, '0'); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; });
      await p.fill('[data-run=date]', `${dayIso}T07:00`);
      await p.fill('[data-run=durSec]', '11500');
      check('Bike: time alone switches Save on', await p.evaluate(() => !document.querySelector('[data-act=saveRun]').disabled) && (await p.locator('#rtime').innerText()) === '1:15:00');
      await p.fill('[data-run=dist]', '32');
      check('Bike: the card shows 32.00 km, 25.6 km/h and 1:15:00 while typing', (await p.locator('#rdist').innerText()) === '32.00' && (await p.locator('#pace').innerText()) === '25.6' && /average km\/h/.test(await p.locator('#rhero').innerText()));
      check('Bike form fits the phone width', await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await p.click('button[data-act=chip][data-name=rloc][data-val=Gym]');
      await p.click('button[data-act=saveRun]');
      check('Bike saved → Home with "Bike ride saved"', (await where()) === '#/' && (await p.locator('.toast').allInnerTexts()).some(t => t.includes('Bike ride saved')));
      check('Home: running km unchanged by the bike ride', (await kmRun()) === kmBefore, `${kmBefore} → ${await kmRun()}`);
      const strip = await p.evaluate(iso => { const mon = new Date(); mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7)); const i = Math.round((new Date(iso + 'T12:00') - new Date(mon.getFullYear(), mon.getMonth(), mon.getDate(), 12)) / 864e5); const c = document.querySelectorAll('.week .pc')[i]; return `${getComputedStyle(c.querySelector('.d i') || c).backgroundColor} ${c.getAttribute('aria-label')}`; }, dayIso);
      check('Home: the bike day has a blue bar below the line, read as cardio minutes', /^rgb\(110, 168, 254\) .* 75 min cardio$/.test(strip), strip);
      check('Home: no bike or swim count in This week', !/bike|swim/i.test(await p.locator('.week').innerText()));
      const recent = await p.locator('.rows').innerText();
      check('Home Recent: "Indoor bike" with 32 km · 1:15:00 · 25.6 km/h', /Indoor bike\s+Gym · 1:15:00\s+32 km\s+25\.6 km\/h/.test(recent), recent.replace(/\n/g, ' / '));
      await p.click('button[data-h="#/run/new"]');
      check('the next new entry starts again at Run', (await p.locator('.sportseg button.on').innerText()) === 'Run' && (await p.locator('#rcap').innerText()).startsWith('Easy run'));
      await p.click('.sportseg button[data-val=swim]');
      check('Swim: Pool chosen, distance in metres', (await p.locator('#rcap').innerText()) === 'Pool swim' && (await p.locator('.chip.on[data-name=rset]').innerText()) === 'Pool' && /Distance \(m\)/.test(await p.locator('section.form').innerText()));
      await p.fill('[data-run=dist]', '1000'); await p.fill('[data-run=durSec]', '2800');
      check('Swim: the card shows 1,000 m and 2:48 /100 m', (await p.locator('#rdist').innerText()) === '1,000' && (await p.locator('#pace').innerText()) === '2:48' && /pace per 100 m/.test(await p.locator('#rhero').innerText()));
      await p.click('button[data-act=saveRun]');
      check('Swim saved → Home with "Swim saved"', (await where()) === '#/' && (await p.locator('.toast').allInnerTexts()).some(t => t.includes('Swim saved')));
      await tab('History');
      const hist = await p.locator('main').innerText();
      check('History: Pool swim (1,000 m, 2:48 /100 m) and Indoor bike (32 km, 25.6 km/h) rows', /Pool swim[\s\S]*1,000 m\s+2:48 \/100 m/.test(hist) && /Indoor bike[\s\S]*32 km\s+25\.6 km\/h/.test(hist), hist.slice(0, 300).replace(/\n/g, ' / '));
      await p.click('.seg button[data-val=run]');
      const cardio = await p.locator('.rows a.rr').evaluateAll(rs => rs.map(r => r.getAttribute('href')));
      check('History: the "Cardio" filter shows runs, bike and swim, no sessions', (await p.locator('.seg button.on').innerText()) === 'Cardio' && cardio.length > 2 && cardio.every(h => h.startsWith('#/run/')) && /Indoor bike/.test(await p.locator('main').innerText()));
      await p.click('.rows a.rr:has-text("Pool swim")');
      check('edit a swim: title "Swim", no Run · Bike · Swim switch', (await p.locator('header.top h1').innerText()) === 'Swim' && await p.locator('.sportseg').count() === 0);
      await p.fill('[data-run=dist]', '1500'); await p.click('button[data-act=saveRun]');
      check('edited swim → back to History with 1,500 m', (await where()) === '#/history' && /Pool swim[\s\S]*1,500 m/.test(await p.locator('main').innerText()));
      await p.click('.rows a.rr:has-text("Indoor bike")');
      await p.click('button[data-act=delAct]'); await p.waitForTimeout(300);
      check('delete a bike ride (after confirm) → gone from History', (await where()) === '#/history' && !/Indoor bike/.test(await p.locator('main').innerText()));
      await tab('Progress'); await p.click('.tabs button:has-text("Running")');
      const runBar = await p.locator('.weeks .pc.today .u i').evaluate(b => getComputedStyle(b).backgroundColor).catch(() => 'no bar');
      check('km per week: the bar for this week (a run was logged) is running blue', runBar === 'rgb(110, 168, 254)', runBar);
      await tab('Progress'); await p.click('.tabs button:has-text("Overview")'); await p.waitForSelector('.ov');
      const ov = await p.locator('.ov').innerText().catch(() => '');
      check('Overview: a "Bike and swim" part next to Running', /Bike and swim\s+Bike rides\s+same\s*0\s+Swims\s+\+1\s*1\s+Time\s+\+?[^\n]*\s*\d+m/.test(ov), ov.replace(/\n/g, ' / '));
      await p.click('.tabs button:has-text("Lifting")');
      await tab('Home');
    }

    section('Backup and restore');
    await tab('More');
    const [dl] = await Promise.all([p.waitForEvent('download'), p.click('button[data-act=shareBackup]')]);
    const backupPath = path.join(tmp, 'backup.json'); await dl.saveAs(backupPath);
    const backup = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
    await p.waitForTimeout(400);
    check('Share backup (no share sheet in tests) saves a full backup', backup.app === 'lift-run-journey' && backup.data.sessions.length > 0);
    check('the one backup includes the photo (no separate photo backup)', Array.isArray(backup.data.photos) && backup.data.photos.length === 1 && /^data:image\/jpeg;base64,/.test(backup.data.photos[0].data));
    check('More shows the photo and its size next to the backup', /· 1 photo, (\d+ KB|\d+\.\d MB)/.test(await p.locator('.bk .nums').innerText()), await p.locator('.bk').innerText());
    const fits = await p.evaluate(() => { const v = document.querySelector('.list .row .v'); v.textContent = 'Jakarta International Marathon 2027 · 300 days'; return [...document.querySelectorAll('main .list')].every(l => l.scrollWidth <= l.clientWidth + 1 && [...l.children].every(r => r.getBoundingClientRect().right <= l.getBoundingClientRect().right + 1)); });
    check('More: a long value (race name) is shortened with … and never pushes rows past the card', fits);
    check('last backup date recorded (no reminder dot)', await p.locator('.tabbar .dot').count() === 0);
    const p2 = await ctx.newPage();
    const dialogs2 = []; p2.on('dialog', d => { dialogs2.push(d.message()); d.accept(); });
    const styled2 = async () => (await p2.evaluate(() => window.__dialogs || []))[0] || '';
    await p2.goto(URL + '#/more'); await p2.waitForSelector('#restoreFile');
    await p2.setInputFiles('#restoreFile', backupPath); await p2.waitForTimeout(1200);
    const rs = await styled2();
    check('restore shows what is in the file before replacing', /Backup from[\s\S]*In the backup[\s\S]*sessions[\s\S]*1 photo\b[\s\S]*On this phone now/.test(rs) && dialogs2.length === 0, rs.replace(/\n/g, ' '));
    // The share sheet sends the backup as .txt (Android allows plain text); Restore must accept it.
    const txtPath = path.join(tmp, 'backup.txt'); fs.copyFileSync(backupPath, txtPath);
    await p2.evaluate(() => { window.__dialogs.length = 0; });
    await p2.setInputFiles('#restoreFile', txtPath); await p2.waitForTimeout(1200);
    check('restore accepts the shared .txt backup', /Backup from/.test(await styled2()) && (await p2.locator('.toast').allInnerTexts()).some(x => /restored/i.test(x)));
    check('share uses a plain-text file (allowed by Android)', /name\.replace\(\/\\\.json\$\/, '\.txt'\)/.test(fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8')) && /type: 'text\/plain'/.test(fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8')));
    check('the backup includes bike and swim', Array.isArray(backup.data.activities) && backup.data.activities.length === 1 && backup.data.activities[0].sport === 'swim' && backup.data.activities[0].dist === 1500);
    // An older backup (before v4.4) has no bike/swim at all: it restores without error and leaves none.
    const oldPath = path.join(tmp, 'backup-old.json'); const old = JSON.parse(fs.readFileSync(backupPath, 'utf8')); delete old.data.activities; fs.writeFileSync(oldPath, JSON.stringify(old));
    await p2.evaluate(() => { window.__dialogs.length = 0; });
    await p2.setInputFiles('#restoreFile', oldPath); await p2.waitForTimeout(1200);
    const oldToasts = await p2.locator('.toast').allInnerTexts();
    await p2.goto(URL + '#/history'); await p2.waitForTimeout(300);
    check('an old backup without bike/swim restores fine (none left)', oldToasts.some(x => /restored/i.test(x)) && !/Pool swim/.test(await p2.locator('main').innerText()), oldToasts.join(' | '));
    await p2.close();

    section('Offline and version');
    await p.goto(URL); await p.waitForTimeout(1500);
    await ctx.setOffline(true);
    await p.reload(); await p.waitForSelector('.week', { timeout: 5000 }).catch(() => {});
    check('app opens offline', await p.locator('.week').count() === 1);
    await ctx.setOffline(false);
    await tab('More');
    const ver = ((await p.locator('main').innerText()).match(/v\d+(?:\.\d+)+/) || [''])[0];
    const swv = /VERSION = 'lrj-([\d.]+)'/.exec(fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8'))?.[1];
    check(`version shown (${ver}) matches sw.js (${swv})`, ver === `v${swv}`);
    const swSrc = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    const swFiles = [...swSrc.slice(swSrc.indexOf('const FILES'), swSrc.indexOf('];')).matchAll(/'([^']+)'/g)].map(m => m[1]).filter(f => f !== './');
    const used = [...fs.readdirSync(path.join(ROOT, 'js')).filter(f => f.endsWith('.js')).map(f => `js/${f}`), ...fs.readdirSync(path.join(ROOT, 'css')).map(f => `css/${f}`), ...fs.readdirSync(path.join(ROOT, 'icons')).map(f => `icons/${f}`), ...fs.readdirSync(path.join(ROOT, 'fonts')).filter(f => f.endsWith('.woff2')).map(f => `fonts/${f}`)];
    check('offline cache lists every script, style, icon and font, and every listed file exists', used.every(f => swFiles.includes(f)) && swFiles.every(f => fs.existsSync(path.join(ROOT, f))), used.filter(f => !swFiles.includes(f)).concat(swFiles.filter(f => !fs.existsSync(path.join(ROOT, f)))).join(', '));
    check('fonts are loaded from the app itself (fonts/)', [...fontsLoaded].length > 0 && [...fontsLoaded].every(f => f.startsWith('fonts/')), [...fontsLoaded].join(', '));
    check('no request ever leaves the app (no external fonts, scripts or analytics)', offsite.length === 0, offsite.slice(0, 3).join(', '));
    check('Content-Security-Policy is unchanged (strict)', fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').includes(`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'`));

    section('Updates without pull-to-refresh');
    check('pull-to-refresh is disabled', await p.evaluate(() => getComputedStyle(document.body).overscrollBehaviorY) === 'contain');
    await p.click('button[data-act=checkUpdate]');
    await p.waitForFunction(() => [...document.querySelectorAll('.toast')].some(t => /latest version|Updating/.test(t.textContent)), null, { timeout: 8000 }).catch(() => {});
    const toasts = await p.locator('.toast').allInnerTexts();
    check('More → Check for updates reports the latest version', toasts.some(t => t.includes(`You're on the latest version (${ver})`)), toasts.join(' | '));
    await ctx.setOffline(true);
    await p.click('button[data-act=checkUpdate]'); await p.waitForTimeout(300);
    check('Check for updates while offline says "No internet"', (await p.locator('.toast').allInnerTexts()).some(t => /No internet/.test(t)));
    await ctx.setOffline(false);
    section('Cloudflare: login and files');
    {
      execFileSync(process.execPath, [path.join(ROOT, 'cloud/build.mjs')]);
      const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.relative(path.join(ROOT, 'dist'), path.join(d, e.name)).split(path.sep).join('/')]));
      const site = walk(path.join(ROOT, 'dist')).sort(), want = [...new Set(['_headers', 'index.html', 'sw.js', 'fonts/OFL.txt', 'js/BODY-LICENSE.txt', ...swFiles])].sort();
      check('the site holds only the app: no tests, SPEC or design files', site.join() === want.join(), site.filter(f => !want.includes(f)).concat(want.filter(f => !site.includes(f))).join());
      check('only the Cloudflare copy has a login', fs.readFileSync(path.join(ROOT, 'dist/index.html'), 'utf8').includes('<html lang="en" data-cloud>') && !fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').includes('data-cloud'));
      const hdr = fs.readFileSync(path.join(ROOT, 'dist/_headers'), 'utf8'), meta = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').match(/Security-Policy" content="([^"]+)"/)[1];
      check('Cloudflare sends the same security rules as index.html, and no other site can frame the app', hdr.includes(`Content-Security-Policy: ${meta}; frame-ancestors 'none'\n`) && /X-Frame-Options: DENY/.test(hdr) && /nosniff/.test(hdr));
      const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')), lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8')), locked = Object.entries(lock.packages).filter(([k]) => k);
      check('the deploy tool is one fixed version; every package has a fingerprint and comes from npm', /^\d+\.\d+\.\d+$/.test(pkg.devDependencies.wrangler) && !pkg.dependencies && lock.packages['node_modules/wrangler'].version === pkg.devDependencies.wrangler && locked.length > 0 && locked.every(([, v]) => /^sha512-/.test(v.integrity) && v.resolved.startsWith('https://registry.npmjs.org/')) && /^ignore-scripts=true$/m.test(fs.readFileSync(path.join(ROOT, '.npmrc'), 'utf8')));
      check('no email address in the Cloudflare files', !['wrangler.jsonc', 'cloud/worker.js', 'cloud/build.mjs', 'js/cloud.js'].some(f => /[\w.]+@[\w-]+\.\w+/.test(fs.readFileSync(path.join(ROOT, f), 'utf8'))));

      await loginPages(browser, srv, URL, errors);
    }
    section('A bad backup file cannot harm the data (v5.2)');
    {
      const { checkBackup } = await import(pathToFileURL(path.join(ROOT, 'js/util.js')));
      const T = '2026-11-01T07:00', PIC = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
      const good = () => ({ app: 'lift-run-journey', version: 1, exportedAt: '2026-11-02T00:00:00.000Z', data: {
        exercises: [{ id: 'e1', name: 'Bench <test> & "press"', kind: 'lift', format: 'wr', equipment: 'dumbbell', group: 'chest', step: 2.5, repMin: 8, repMax: 12, load: 'single' }],
        sessions: [{ id: 's1', start: T, end: '2026-11-01T08:00', location: 'Gym', status: 'done', notes: 'felt <b>good</b>', entries: [{ exId: 'e1', sets: [{ w: 10, r: 10, doneAt: T }] }] }],
        runs: [{ id: 'r1', date: T, type: 'Easy', distKm: 5, durSec: 1800, location: 'Gym' }], races: [{ id: 'c1', name: '10K', date: '2027-03-01', distKm: 10, targetSec: null, resultSec: null }],
        bodyweight: [{ id: 'b1', date: '2026-11-01', kg: 70 }], photos: [{ id: 'r1', data: PIC, at: T }], activities: [{ id: 'a1', date: T, sport: 'bike', setting: null, durSec: 1800, dist: null }], meta: [{ id: 'offshorePeriods', value: '' }] } });
      const X = '"><b class="inj">X</b><a class="inj" href="https://evil.test/">y</a>';
      const broken = {
        'a session without id': d => { delete d.sessions[0].id; }, 'a session without exercises': d => { delete d.sessions[0].entries; }, 'a session that is empty': d => { d.sessions[0] = null; },
        'HTML in an id': d => { d.runs[0].id += X; }, 'HTML in a date': d => { d.sessions[0].start += X; }, 'HTML in a distance': d => { d.runs[0].distKm = X; }, 'HTML in a body weight': d => { d.bodyweight[0].kg = X; }, 'an endless body weight': d => { d.bodyweight[0].kg = Infinity; }, 'HTML in a set': d => { d.sessions[0].entries[0].sets[0].r = X; }, 'HTML in a drop set': d => { d.sessions[0].entries[0].sets[0].drop = [{ w: 5, r: X }]; },
        'a photo that is not a picture': d => { d.photos[0].data = 'https://evil.test/x.png'; }, 'HTML after a photo': d => { d.photos[0].data += X; }, 'an exercise without name': d => { delete d.exercises[0].name; },
        'a race without date': d => { d.races[0].date = null; }, 'an unknown sport': d => { d.activities[0].sport = X; }, 'meta that is not a list': d => { d.meta = {}; },
      };
      const passed = Object.entries(broken).filter(([, f]) => { const b = good(); f(b.data); return !/^This backup is damaged/.test(checkBackup(b) || ''); }).map(([k]) => k);
      check('every kind of damaged or made-up backup is refused', passed.length === 0, passed.join());
      const old = good(); ['photos', 'activities', 'meta'].forEach(k => delete old.data[k]);
      check('a good backup passes, an old one without photos or bike/swim too; other files do not', checkBackup(good()) === null && checkBackup(old) === null && [null, [], {}, { app: 'lift-run-journey' }, { app: 'x', data: {} }].every(f => /^Not a Lift/.test(checkBackup(f) || '')));

      const odd1 = good(); odd1.data.runs[0].date = ''; odd1.data.exercises[0].name = ''; odd1.data.sessions[0].end = null; odd1.data.sessions[0].entries[0].sets = [{}, { w: null, r: null, rL: 8, rR: 8, rir: 3, rpe: 7.5 }]; odd1.data.runs[0].distKm = null;
      check('odd records the app could have saved itself never block a restore', checkBackup(odd1) === null, checkBackup(odd1));

      const c = await browser.newContext({ viewport: { width: 390, height: 844 } }); const q = await c.newPage(); const errs = [];
      q.on('pageerror', e => errs.push(e.message)); q.setDefaultTimeout(8000);
      await q.goto(URL); await q.waitForSelector('.week'); await q.evaluate(() => { window.__dlgManual = true; });
      const dump = () => q.evaluate(async () => { const { db, STORES } = await import('./js/db.js'); return JSON.stringify(await Promise.all(STORES.map(s => db.all(s)))); });
      const pickFile = async (o, name = 'x.json') => { await q.evaluate(() => { location.hash = '#/more'; }); await q.waitForSelector('#restoreFile', { state: 'attached' }); await q.setInputFiles('#restoreFile', { name, mimeType: 'application/json', buffer: Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)) }); await q.waitForSelector('.dlg'); return q.locator('.dlg').innerText(); };
      const closeDlg = async () => { await q.locator('.dlg button').last().click(); await q.waitForFunction(() => !document.querySelector('.dlg')); };
      await pickFile(good()); await q.click('.dlg button:has-text("Replace all data")'); await q.waitForFunction(() => /Backup restored/.test(document.body.innerText));
      const before = await dump();
      check('a good backup restores exactly', ['"s1"', '"r1"', '"b1"', '"a1"', '"c1"', 'felt <b>good</b>'].every(t => before.includes(t)));
      await q.evaluate(() => { location.hash = '#/run/r1'; }); await q.waitForSelector('[data-run=date]'); await q.fill('[data-run=date]', ''); await q.click('[data-act=saveRun]'); await q.waitForSelector('.dlg');
      check('a run cannot be saved without a date', /Date and time are needed/.test(await q.locator('.dlg').innerText())); await closeDlg();
      const bad = good(); delete bad.data.sessions[0].id; bad.data.bodyweight = [];
      const said = await pickFile(bad); await closeDlg();
      const said2 = await pickFile('not json at all'); await closeDlg();
      check('a damaged file: told so, never offered, and the data is exactly as before', /Restore failed/.test(said) && /damaged \(sessions\)/.test(said) && !/Replace all data/.test(said) && /Not a Lift Run Journey backup/.test(said2) && await dump() === before, said.replace(/\n/g, ' ') + ' | ' + said2.replace(/\n/g, ' '));
      const undone = await q.evaluate(async () => { const { db } = await import('./js/db.js'); try { await db.replaceAll({ sessions: [{ id: 'new' }], runs: [{ id: 'new' }], activities: [{ noId: 1 }] }); return 'no error'; } catch (e) { return e.name; } });
      check('a restore that fails halfway is undone completely', undone === 'DataError' && await dump() === before, undone);

      const odd = good(); odd.data.meta = [{ id: 'migrations', value: 5 }];
      await pickFile(odd); await q.click('.dlg button:has-text("Replace all data")'); await q.waitForFunction(() => /cannot be opened/.test(document.querySelector('.dlg')?.innerText || ''));
      await closeDlg();
      const undone2 = await dump();
      check('a backup the app cannot start with: the old data is put back', ['"s1"', '"r1"', '"b1"', '"a1"', '"c1"'].every(t => undone2.includes(t)) && !undone2.includes('"value":5'), undone2.slice(0, 200));

      // Second lock: even when such text is already in the database, it shows as text and never becomes part of the page.
      // Round 1: ids too (the lists). Round 2: normal ids, because a page only opens on those.
      const day = await q.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
      const seed = I => q.evaluate(async ({ X, I, T, day }) => {
        const { db } = await import('./js/db.js');
        const set = { w: 10, r: 10, rir: X, rpe: X, doneAt: T, drop: [{ w: 5, r: X }] };
        const ex = { id: 'e1', name: 'Bench' + X, kind: 'lift', format: 'wr', equipment: 'dumbbell' + X, group: 'chest' + X, step: 2.5, repMin: 8, repMax: 12, load: 'single' };
        const ses = (id, start, status) => ({ id: id + I, start, end: status === 'done' ? start : null, location: 'Gym' + X, status, sleep: X, notes: X, title: X, entries: [{ exId: 'e1', sets: [set, { ...set, r: X }] }] });
        await db.replaceAll({ exercises: [ex], sessions: [ses('s1', day + 'T07:00', 'done'), ses('s2', T, 'done'), ses('s3', day + 'T09:00', 'active')],
          runs: [{ id: 'r1' + I, date: day + 'T07:00', type: 'Easy' + X, distKm: 5, durSec: 1800, avgHr: X, location: 'Gym' + X, notes: X }, { id: 'r2' + I, date: T, type: 'Race', raceName: X, distKm: 5, durSec: 1900, location: X }],
          races: [{ id: 'c1' + I, name: X, date: '2099-03-01', distKm: X }], bodyweight: [{ id: 'b1' + I, date: '2026-11-01', kg: X }, { id: 'b2' + I, date: '2026-11-02', kg: 70 }],
          photos: [{ id: 'r1' + I, data: X }, { id: 's1' + I, data: X }], activities: [{ id: 'a1' + I, date: day + 'T06:00', sport: 'bike', setting: X, durSec: 1800, dist: 20, location: X, avgHr: X, notes: X }], meta: [{ id: 'offshorePeriods', value: X }] });
      }, { X, I, T, day });
      await seed(X);
      errs.length = 0;
      await q.evaluate(() => { location.hash = '#/'; }); await q.reload(); await q.waitForSelector('.week');
      const inj = {}, seen = {};
      const look = async (name, click) => { if (click) { await click(); } await q.waitForTimeout(120); inj[name] = await q.locator('.inj').count(); seen[name] = (await q.locator('main').innerText()).includes('class="inj"'); };
      const go = h => q.evaluate(x => { location.hash = '#/' + x; }, h);
      await look('home');
      for (const h of ['history', 'plan', 'progress', 'more', 'exercises', 'races', 'body', 'import', 'exercise/e1']) await look(h, () => go(h));
      for (const k of ['running', 'overview']) { await go('progress'); await look('progress ' + k, () => q.click(`[data-act=ptab][data-k=${k}]`)); }
      await seed(''); await q.reload(); await q.waitForSelector('main');
      for (const [n, sel] of [['session', '.rr[href*="session/s1"]'], ['run', '.rr[href*="run/r1"]'], ['bike', '.rr[href*="run/a1"]']]) { await go('history'); await q.waitForSelector(sel); await look(n, () => q.locator(sel).first().click()); }
      await go(''); await q.waitForSelector('.resume'); await look('workout', () => q.click('.resume'));
      if (!await q.locator('[data-act=showHist]').count()) await look('workout open', () => q.locator('[data-act=exOpen]').first().click());
      await look('exercise history', () => q.locator('[data-act=showHist]').first().click());
      if (await q.locator('[data-act=histTab][data-k=history]').count()) await look('exercise history list', () => q.click('[data-act=histTab][data-k=history]'));
      const hit = Object.keys(inj).filter(k => inj[k]);
      check('HTML inside stored data never becomes part of any page', hit.length === 0 && errs.length === 0, JSON.stringify(inj) + ' ' + errs.join(' | '));
      check('that text was really on the pages, shown as plain text', ['home', 'history', 'body', 'races', 'session', 'exercises'].every(k => seen[k]), JSON.stringify(seen));
      await c.close();
    }
    section('Sets without numbers never stop a page');
    {
      const c = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' }), q = await c.newPage(), errs = [];
      q.setDefaultTimeout(9000); q.on('pageerror', e => errs.push(e.message)); q.on('console', m => m.type() === 'error' && errs.push(m.text()));
      await q.goto(URL); await q.waitForSelector('.week');
      const opened = async sel => { await q.waitForSelector('main'); await q.waitForTimeout(150); return !(await q.locator('main').innerText()).includes('did not open') && (!sel || await q.locator(sel).count() > 0); };
      // By hand: a new exercise, one set ticked with nothing typed, Finish. Then Lift again.
      const lift = async () => { await q.click('[data-act=newPlan]'); await q.waitForTimeout(200); };
      await lift(); await q.click('.chip:has-text("Gym")'); await q.click('[data-act=openPicker]'); await q.fill('#pickq', 'Bench Press (Dumbbell)'); await q.locator('.sheet .pick').first().click(); if (await q.locator('.sheet').count()) await q.click('.sheethead [data-act=closePicker]');
      await q.click('[data-act=startSession]'); await q.waitForSelector('.setrow'); await q.locator('button.done').first().click(); await q.locator('[data-act=finish]').first().click(); await q.waitForSelector('.done1');
      await q.goto('about:blank'); await q.goto(URL); await q.waitForSelector('.week'); await lift();
      check('a set ticked with nothing typed, saved: Lift opens again', await opened('.checkin') && await q.locator('[data-act=copyLast]').count() + await q.locator('[data-act=openPicker]').count() > 0);
      await q.click('.chip:has-text("Gym")'); if (await q.locator('[data-act=copyLast]').count()) await q.click('[data-act=copyLast]');
      check('and that exercise can be planned again, as a first time', await opened('.ex2') && /First time/.test(await q.locator('.ex2').innerText()));
      await q.click('[data-act=startSession]'); check('and started', await opened('.setrow'));
      // Every shape of incomplete set, in every kind of exercise, on every page.
      const ids = await q.evaluate(async () => {
        const { db } = await import('./js/db.js'), sh = [[{ doneAt: 1, drop: [] }], [{ w: 40, drop: [] }], [{ r: 0 }], [{ sec: 60 }], [{ w: 40, m: 30 }], [{ rL: 8 }], [{ w: null, r: null, drop: [{ w: 5 }] }]];
        const ex = (await db.all('exercises')).filter((e, i) => e.kind === 'lift' ? i % 3 === 0 : i % 5 === 0), iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T07:00`;
        for (const s of await db.all('sessions')) await db.del('sessions', s.id);
        const out = [];
        for (let i = 0; i < sh.length; i++) { const d = new Date(); d.setDate(d.getDate() - i - 1); const s = { id: 'odd' + i, start: iso(d), end: null, location: ['Home', 'Gym', 'Offshore'][i % 3], status: 'done', source: 'app', entries: ex.map((e, k) => ({ exId: e.id, order: k, target: null, sets: sh[(i + k) % sh.length], note: '' })) }; out.push(s.id); await db.put('sessions', s); }
        await db.setMeta('draft', null); return { s: out, e: ex.map(e => e.id) };
      });
      await q.goto('about:blank'); await q.goto(URL); await q.waitForSelector('.week'); errs.length = 0;
      const failed = [], look = async (n, sel) => { if (!await opened(sel)) failed.push(n); };
      for (const h of ['', 'history', 'progress', 'more', 'exercises', 'program', ...ids.s.flatMap(i => [`session/${i}`, `workout/${i}`])]) { await q.evaluate(x => { location.hash = '#/' + x; }, h); await look(h || 'home'); }
      for (const id of ids.e) { const bad = await q.evaluate(async i => { location.hash = '#/progress'; await new Promise(r => setTimeout(r, 30)); return document.querySelector('main').innerText.includes('did not open') ? i : ''; }, id); if (bad) failed.push(bad); }
      await q.goto('about:blank'); await q.goto(URL); await q.waitForSelector('.week'); await lift(); await look('plan', '.checkin');
      for (const loc of ['Home', 'Gym', 'Offshore']) { await q.click(`.chip:has-text("${loc}")`); await look('plan ' + loc); if (await q.locator('[data-act=copyLast]').count()) { await q.click('[data-act=copyLast]'); await look('copy ' + loc, '.ex2'); } }
      await q.click('[data-act=startSession]'); await look('start', '.setrow');
      check('incomplete sets of every shape: every page opens, and a session starts', !failed.length && !errs.length, failed.concat(errs).join(' | ').slice(0, 400));
      await c.close();
    }
    section('Update keeps existing data (database v1 → v2 adds photos)');
    {
      const c = await browser.newContext(); const q = await c.newPage();
      await q.goto(URL + 'manifest.webmanifest');
      // An old phone: database version 1 with one session, created before v2.18.
      await q.evaluate(() => new Promise((res, rej) => {
        const r = indexedDB.open('lift-run-journey', 1);
        r.onupgradeneeded = () => { for (const st of ['exercises', 'sessions', 'runs', 'races', 'bodyweight', 'meta']) r.result.createObjectStore(st, { keyPath: 'id' }); };
        r.onsuccess = () => { const t = r.result.transaction('sessions', 'readwrite'); t.objectStore('sessions').put({ id: 'old-s', start: '2026-11-01T07:00', end: '2026-11-01T08:00', location: 'Home', status: 'done', entries: [] }); t.oncomplete = () => { r.result.close(); res(); }; t.onerror = rej; };
      }));
      await q.goto(URL); await q.waitForSelector('.week');
      const after = await q.evaluate(() => new Promise(res => { const r = indexedDB.open('lift-run-journey'); r.onsuccess = () => { const d = r.result; d.transaction('sessions').objectStore('sessions').get('old-s').onsuccess = ev => res({ v: d.version, old: !!ev.target.result, photos: d.objectStoreNames.contains('photos'), acts: d.objectStoreNames.contains('activities') }); }; }));
      check('old data survives the update; the photos and activities (bike/swim) stores are added', after.v === 4 && after.old && after.photos && after.acts, JSON.stringify(after));
      await c.close();
    }

    section('Training program');
    {
      const c = await browser.newContext({ viewport: { width: 400, height: 860 } });
      const q = await c.newPage();
      q.on('pageerror', e => errors.push(e.message));
      q.on('dialog', d => d.accept());
      await q.goto(URL); await q.waitForSelector('.week');
      check('Home without a program: "Start a session"', (await q.locator('[data-act=newPlan] span').innerText()) === 'Start a session');
      await q.click('button[data-act=newPlan]');
      check('Plan offers a program (optional)', await q.locator('.offer', { hasText: 'Want a training program?' }).count() === 1);
      // An exercise whose range the user changed (Face Pull 10–15) keeps it; small isolation on the default 8–12 gets 12–20.
      // set: [name, lo, hi] changes one exercise's range; without it, returns every exercise (name, range).
      const idbEx = set => q.evaluate(set => new Promise(res => { const r = indexedDB.open('lift-run-journey'); r.onsuccess = () => { const st = r.result.transaction('exercises', 'readwrite').objectStore('exercises'); st.getAll().onsuccess = ev => { const all = ev.target.result; if (set) { const e = all.find(x => x.name === set[0]); e.repMin = set[1]; e.repMax = set[2]; st.put(e).onsuccess = () => res(); } else res(all.map(x => `${x.name} ${x.repMin}-${x.repMax}`).join(', ')); }; }; }), set);
      await idbEx(['Face Pull (Cable)', 10, 15]);
      await q.goto(URL + '#/program'); await q.reload(); await q.waitForSelector('.pq');
      // Plan's title: "Program #1 · Back & Quads", or "Free session". Program page: which program is next.
      const planTitle = async () => { const h = await q.locator('.dayhead h1').innerText(), l = await q.locator('.dayhead .lead').innerText(); return l.startsWith('Program #') ? `${l.split(' · ')[0]} · ${h}` : h; };
      const nextUp = async () => (/next · /.test(await q.locator('main > h2').innerText()) ? (await q.locator('.progseg .on').innerText()).trim() : 'not next');
      const pf = (k, v) => q.click(`button[data-act=pf][data-k="${k}"][data-v="${v}"]`);
      await pf('prio', 'Back'); await pf('prio', 'Shoulders'); await pf('prio', 'Glutes');
      check('at most 2 priority muscles', await q.locator('button[data-k=prio].on').count() === 2);
      for (const e of ['machine', 'cable', 'smith', 'bar']) await pf('equip', e);
      await q.click('button[data-act=pfMachines]');
      check('"Which machines?" lists the machines (Multi press included), all ticked', await q.locator('.mlist .row').count() === PG.MACHINES.length && PG.MACHINES.length === 11 && await q.locator('.mlist .ck.off').count() === 0);
      await q.click('button[data-act=pfMachines]:has-text("Done")');
      await q.click('button[data-act=createProgram]'); await q.waitForSelector('.progseg');
      const names = await q.locator('.list .row .nm').allInnerTexts();
      check('program page: Program #1 with 7 exercises, 2 sets, reps from the exercise (8–12)', names.length === 7 && (await q.locator('.list .row .right').first().innerText()).replace(/\s+/g, ' ') === '2 sets 8–12 reps', names.join(', '));
      check('program page: priorities named, no set totals', /Priority: Back and Shoulders/.test(await q.locator('header .lead').innerText()) && await q.locator('.vol').count() === 0);
      check('program page fits the phone width', await q.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await q.click('button[data-act=progDay][data-i="1"]');
      check('tabs read "Program #1–#3" (no "Day"); #2 shows Back & Hamstrings', (await q.locator('.seg button').allInnerTexts()).map(x => x.trim()).join('|') === 'Program #1|Program #2|Program #3' && (await q.locator('main > h2').innerText()).startsWith('Back & Hamstrings') && (await q.locator('.progseg .on').innerText()).trim() === 'Program #2', (await q.locator('.seg button').allInnerTexts()).join('|'));
      const stored = await q.evaluate(() => new Promise(res => { const r = indexedDB.open('lift-run-journey'); r.onsuccess = () => { r.result.transaction('meta').objectStore('meta').get('program').onsuccess = ev => res(ev.target.result?.value); }; }));
      check('program saved in meta (part of every backup)', stored && stored.sets === 2 && stored.perSession === 7 && stored.answers.prio.join() === 'Back,Shoulders');
      const allRows = async () => { const out = []; for (let i = 0; i < 3; i++) { await q.click(`button[data-act=progDay][data-i="${i}"]`); out.push(...(await q.locator('.list .row').allInnerTexts()).map(t => t.replace(/\s+/g, ' '))); } return out; };
      let rows = await allRows();
      check('small isolation exercises aim for 12–20 reps (lateral raise)', rows.some(t => /^Lateral Raise .* 12–20 reps$/.test(t)), rows.filter(t => /Lateral/.test(t)).join(' | '));
      check('a range you changed is kept (Face Pull 10–15)', rows.some(t => /Face Pull \(Cable\).* 10–15 reps$/.test(t)), rows.filter(t => /Face Pull/.test(t)).join(' | '));
      check('compound lifts keep their own range (8–12)', rows.some(t => /Lat Pulldown \(Cable\).* 8–12 reps$/.test(t)));
      const rdl = 'Romanian Deadlift (Dumbbell)';
      check('the program has Romanian Deadlift before replacing it', rows.some(t => t.includes(rdl)));
      // v5.7: tap an exercise → Up, Down, Replace, Remove.
      for (let i = 0; i < 3; i++) { await q.click(`button[data-act=progDay][data-i="${i}"]`); if (await q.locator(`.list .row[data-n="${rdl}"]`).count()) break; }
      const dayNames = () => q.locator('.list .row .nm').allInnerTexts();
      check('program page: no buttons until an exercise is tapped, no hint line', await q.locator('.tools').count() === 0 && !/Tap an exercise/.test(await q.locator('main').innerText()));
      const d0 = await dayNames(), at = d0.indexOf(rdl), dir = at ? 'Up' : 'Down', to = at ? at - 1 : 1;
      await q.click(`.nm[data-n="${rdl}"]`);
      check('the four buttons: Up, Down, Replace, Remove', (await q.locator('.tools .btn').allInnerTexts()).map(t => t.trim()).join('|') === 'Up|Down|Replace|Remove');
      await q.click(`.tools .btn:has-text("${dir}")`); await q.waitForTimeout(150);
      const d1 = await dayNames();
      check('Up / Down moves it one place; the buttons stay open', d1[to] === rdl && d1[at] === d0[to] && d1.length === d0.length && await q.locator('.tools').count() === 1, d1.join(', '));
      await q.reload(); await q.waitForSelector('.progseg'); { const ix = await q.locator('.progseg button').count(); let got = ''; for (let i = 0; i < ix; i++) { await q.click(`button[data-act=progDay][data-i="${i}"]`); const n = await dayNames(); if (n.includes(rdl)) { got = n.join(); break; } } check('the new order is kept after a reload', got === d1.join(), got); }
      await q.click(`.nm[data-n="${rdl}"]`); await q.click('.tools .btn:has-text("Replace")');
      const opts = await q.locator('.sheet .pick span:first-child').allInnerTexts();
      check('Replace: a sheet with other hamstring exercises, none already in the day, no barbell (not in the equipment)', /^Replace Romanian Deadlift/.test(await q.locator('.sheethead b').innerText()) && opts.includes('Lying Leg Curl (Machine)') && !opts.includes(rdl) && !opts.some(n => d1.includes(n)) && opts.every(n => musclesOf({ name: n, kind: 'lift' }).hams), opts.join(', '));
      await q.goBack(); await q.waitForTimeout(150);
      check('Back closes the sheet and nothing changes', await q.locator('.modal').count() === 0 && (await dayNames()).join() === d1.join());
      if (!await q.locator('.tools').count()) await q.click(`.nm[data-n="${rdl}"]`);
      await q.click('.tools .btn:has-text("Replace")'); await q.click('.sheet .pick:has-text("Nordic Hamstring Curl")'); await q.waitForTimeout(300);
      rows = await allRows();
      check('the chosen exercise takes its place in the program', rows.some(t => t.startsWith('Nordic Hamstring Curl Hamstrings')) && !rows.some(t => t.includes(rdl)) && rows.some(t => / Hamstrings /.test(t)), rows.filter(t => /Hamstrings/.test(t)).join(' | '));
      await q.click('button[data-act=progEdit]');
      check('Change answers lists it under "Not in your program"', await q.locator(`button[data-act=pfUnavoid][data-v="${rdl}"]`).count() === 1);
      await q.click(`button[data-act=pfUnavoid][data-v="${rdl}"]`);
      await q.click('button[data-act=createProgram]'); await q.waitForSelector('.progseg');
      check('× brings it back', (await allRows()).some(t => t.includes(rdl)));
      // The list is locked for the cycle: a different list stored for this cycle stays (as after a rule update).
      const metaProg = fn => q.evaluate(fn => new Promise(res => { const r = indexedDB.open('lift-run-journey'); r.onsuccess = () => { const st = r.result.transaction('meta', 'readwrite').objectStore('meta'); st.get('program').onsuccess = ev => { const v = ev.target.result.value; const d = new Date(); if (fn.weeksBack != null) { d.setDate(d.getDate() - 7 * fn.weeksBack); v.created = d.toISOString().slice(0, 10); } if (fn.first) v.lock.g.sessions[0].items[0].n = fn.first; if (fn.unlock) delete v.lock; st.put({ id: 'program', value: v }).onsuccess = () => res(v.lock?.cycle); }; }; }), fn);
      const lockedCycle = await metaProg({ first: 'Push Up' });
      await q.reload(); await q.waitForSelector('.progseg'); await q.click('button[data-act=progDay][data-i="0"]');
      check('the list is locked: the stored cycle list is shown, not rebuilt', lockedCycle === 0 && (await q.locator('.list .row .nm').first().innerText()) === 'Push Up', await q.locator('.list .row .nm').first().innerText());
      check('header shows the week of 6, no cycle number', /week 1 of 6/.test(await q.locator('header .lead').innerText()) && !/cycle/i.test(await q.locator('header .lead').innerText()), await q.locator('header .lead').innerText());
      await metaProg({ weeksBack: 3 }); await q.reload(); await q.waitForSelector('.progseg'); await q.click('button[data-act=progDay][data-i="0"]');
      check('week 4 of the same cycle: same list (no weekly rotation)', (await q.locator('.list .row .nm').first().innerText()) === 'Push Up' && /week 4 of 6/.test(await q.locator('header .lead').innerText()));
      await metaProg({ weeksBack: 6 }); await q.goto(URL); await q.waitForSelector('.week');
      await q.goto(URL + '#/program'); await q.waitForSelector('.progseg'); await q.click('button[data-act=progDay][data-i="0"]');
      const after6 = await metaProg({});
      check('after the deload week a new cycle builds a fresh list and locks it', after6 === 1 && (await q.locator('.list .row .nm').first().innerText()) !== 'Push Up' && /· week 1 of 6/.test(await q.locator('header .lead').innerText()), `${after6} ${await q.locator('.list .row .nm').first().innerText()}`);
      await metaProg({ weeksBack: 0, unlock: true }); await q.reload(); await q.waitForSelector('.progseg');
      await q.click('button[data-act=progDay][data-i="0"]');
      await q.goto(URL); await q.waitForSelector('.week');
      check('Home shows nothing of the program ("Start a session")', (await q.locator('[data-act=newPlan] span').innerText()) === 'Start a session');
      await q.click('button[data-act=newPlan]');
      check('Plan is filled with today\'s 7 exercises', (await planTitle()) === 'Program #1 · Back & Quads' && await q.locator('.ex2').count() === 7);
      await q.click('[data-act=openDaySheet]');
      await q.click('button.pick[data-act=pickDay][data-i="free"]');
      check('Free session: empty plan, the program waits', (await planTitle()) === 'Free session' && await q.locator('.ex2').count() === 0);
      await q.click('[data-act=openDaySheet]'); await q.click('button.pick[data-act=pickDay][data-i="0"]');
      check('pick Program #1 again', await q.locator('.ex2').count() === 7);
      // v4.5: "Free session instead" right on Plan, and back again.
      await q.click('.freelink button');
      check('Plan: "Free session instead" empties the list; the program waits', (await planTitle()) === 'Free session' && await q.locator('.ex2').count() === 0 && (await q.locator('.freelink').innerText()) === 'Back to Program #1');
      await q.click('.freelink button');
      check('Plan: "Back to Program #1" fills the 7 exercises again', (await planTitle()) === 'Program #1 · Back & Quads' && await q.locator('.ex2').count() === 7 && (await q.locator('.freelink').innerText()) === 'Free session instead');
      // Log sets on the first k exercises of the session, then Finish.
      const logFirst = async k => { for (let i = 0; i < k; i++) { const ex = await openEx(q, i); const ins = ex.locator('.setrow').nth(0).locator('input'); for (let j = 0; j < await ins.count(); j++) await ins.nth(j).fill('10'); await ex.locator('button.done').nth(0).click(); await q.waitForTimeout(150); } };
      const sessProg = () => q.evaluate(() => new Promise(res => { const r = indexedDB.open('lift-run-journey'); r.onsuccess = () => { r.result.transaction('sessions').objectStore('sessions').getAll().onsuccess = ev => res(ev.target.result.filter(s => s.status === 'done').sort((a, b) => (a.end < b.end ? 1 : -1))[0]?.program); }; }));
      // Not the program day: 3 of the 7 exercises done (the day's exercises were mostly removed) → the program waits.
      await q.locator('.ex2 .exname').first().click(); await q.click('button[data-act=rmPlan]'); // one removed on Plan before Start
      await q.click('button.chip:has-text("Gym")'); await q.click('button:has-text("Start")');
      await logFirst(3);
      await q.click('button:has-text("Finish")'); await q.waitForSelector('.done1');
      const sp0 = await sessProg(), t0 = await q.locator('.done1 .lead').innerText().catch(() => '');
      check('3 of 7 done → not Program #1: saved as a free session, and the page says "Program #1 is still next"', sp0 && sp0.free === true && sp0.dayIds.length === 7 && sp0.planned.length === 6 && t0 === 'Saved. Program #1 is still next', JSON.stringify(sp0) + ' ' + t0);
      await q.goto(URL + '#/program'); await q.waitForSelector('.progseg');
      check('after that session: Program #1 is still next', await nextUp() === 'Program #1', await nextUp());
      // The program day: 4 of 7 done (half, rounded up) → it counts, 1–3 changed or left out is fine.
      await q.goto(URL); await q.waitForSelector('.week'); await q.click('button[data-act=newPlan]');
      check('Lift shows Program #1 again', (await planTitle()) === 'Program #1 · Back & Quads' && await q.locator('.ex2').count() === 7);
      await q.click('button.chip:has-text("Gym")'); await q.click('button:has-text("Start")');
      await logFirst(4);
      await q.click('button:has-text("Finish")'); await q.waitForSelector('.done1');
      const sp = await sessProg();
      check('4 of 7 done → Program #1 done; the session keeps the day and what was planned', sp && sp.day === 0 && !sp.free && sp.planned.length === 7, JSON.stringify(sp));
      await q.goto(URL); await q.waitForSelector('.week');
      check('after Finish: Home still says only "Start a session"', (await q.locator('[data-act=newPlan] span').innerText()) === 'Start a session');
      await q.goto(URL + '#/program'); await q.waitForSelector('.progseg');
      check('after Finish: Program #2 is next', await nextUp() === 'Program #2', await nextUp());
      // v4.4: Change answers keeps the timeline, and equipment just added shows up at once.
      const progMeta = () => q.evaluate(() => new Promise(res => { const r = indexedDB.open('lift-run-journey'); r.onsuccess = () => { r.result.transaction('meta').objectStore('meta').get('program').onsuccess = ev => res(ev.target.result.value); }; }));
      await q.evaluate(() => new Promise(res => { const r = indexedDB.open('lift-run-journey'); r.onsuccess = () => { const st = r.result.transaction('meta', 'readwrite').objectStore('meta'); st.get('program').onsuccess = ev => { const v = ev.target.result.value; const d = new Date(); d.setDate(d.getDate() - 14); v.created = d.toISOString().slice(0, 10); st.put({ id: 'program', value: v }).onsuccess = res; }; }; }));
      await q.reload(); await q.waitForSelector('.progseg');
      const pm0 = await progMeta();
      check('week 3 of 6 before Change answers', /week 3 of 6/.test(await q.locator('header .lead').innerText()));
      await q.click('button[data-act=progEdit]'); await pf('equip', 'barbell');
      await q.click('button[data-act=createProgram]'); await q.waitForSelector('.progseg');
      const pm1 = await progMeta(), toastTxt = (await q.locator('.toast').allInnerTexts()).join(' | ');
      const lockNames = pm1.lock.g.sessions.flatMap(x => x.items.map(i => i.n));
      check('Change answers keeps the timeline: same start date, still week 3 of 6, Program #2 still next', pm1.created === pm0.created && pm1.next === pm0.next && /week 3 of 6/.test(await q.locator('header .lead').innerText()) && await nextUp() === 'Program #2', `${pm0.created}→${pm1.created} ${pm0.next}→${pm1.next}`);
      check('toast: "Program updated · week 3 of 6 continues"', toastTxt.includes('Program updated · week 3 of 6 continues'), toastTxt);
      check('the barbell just added is used at once in this cycle\'s list', lockNames.some(n => /\(Barbell\)/.test(n)) && JSON.stringify(pm1.fresh) === JSON.stringify({ cycle: 0, list: ['barbell'] }), lockNames.join(', '));
      check('the sets per exercise stay as they were', pm1.sets === pm0.sets && pm1.perSession === pm0.perSession);
      await q.goto(URL); await q.waitForSelector('.week');
      // Deload week: move the start date back 5 weeks.
      await q.evaluate(() => new Promise(res => { const r = indexedDB.open('lift-run-journey'); r.onsuccess = () => { const st = r.result.transaction('meta', 'readwrite').objectStore('meta'); st.get('program').onsuccess = ev => { const v = ev.target.result.value; const d = new Date(); d.setDate(d.getDate() - 36); v.created = d.toISOString().slice(0, 10); st.put({ id: 'program', value: v }).onsuccess = res; }; }; }));
      await q.reload(); await q.waitForSelector('.week');
      await q.click('button[data-act=newPlan]');
      check('deload week: Plan says so', await q.locator('.deloadnote', { hasText: 'Deload week' }).count() === 1);
      await q.click('button.chip:has-text("Gym")'); await q.click('button:has-text("Start")');
      for (let i = 1; i < 7; i++) await openEx(q, i);
      const setCounts = await q.locator('.exopen').evaluateAll(es => es.map(e => e.querySelectorAll('.setrow:not(.drop)').length));
      check('deload: every exercise starts with half the sets (1)', setCounts.length === 7 && setCounts.every(n => n === 1), setCounts.join(','));
      await q.evaluate(() => { window.__dlgManual = true; });
      await q.click('button[data-act=discard]'); await q.waitForSelector('.dlg');
      check('Discard asks in a styled dialog (not the browser pop-up)', /Discard this session\?/.test(await q.locator('.dlg').innerText()) && await q.locator('.dlg [data-ok]').innerText() === 'Discard');
      await q.click('.dlg [data-cancel]'); await q.waitForTimeout(300);
      check('Cancel keeps the session', await q.locator('.dlg').count() === 0 && q.url().includes('#/workout/') && await q.locator('.exopen, .exrow').count() === 7);
      await q.click('button[data-act=discard]'); await q.waitForSelector('.dlg');
      await q.goBack(); await q.waitForTimeout(300);
      check('Back closes the dialog and stays on the session', await q.locator('.dlg').count() === 0 && q.url().includes('#/workout/') && await q.locator('.exopen, .exrow').count() === 7);
      await q.click('button[data-act=discard]'); await q.waitForSelector('.dlg'); await q.keyboard.press('Escape'); await q.waitForTimeout(300);
      check('Escape cancels the dialog too', await q.locator('.dlg').count() === 0 && q.url().includes('#/workout/'));
      await q.evaluate(() => { window.__dlgManual = false; });
      await q.click('button[data-act=discard]').catch(() => {});
      await q.waitForFunction(() => !document.querySelector('.dlg') && !location.hash.startsWith('#/workout')).catch(() => {});
      await q.goto(URL + '#/program'); await q.waitForSelector('.progseg');
      await q.click('button[data-act=progStop]'); await q.waitForTimeout(300);
      await q.goto(URL); await q.waitForSelector('.week');
      check('Stop program: Lift is a free plan again', (await q.locator('[data-act=newPlan] span').innerText()) === 'Start a session');
      const back = await idbEx();
      check('Stop program: ranges come back (lateral raise 8–12, Face Pull still 10–15)', /Lateral Raise \(Cable\) 8-12/.test(back) && /Lateral Raise \(Dumbbell\) 8-12/.test(back) && /Face Pull \(Cable\) 10-15/.test(back), back);
      await q.click('button[data-act=newPlan]');
      await q.click('button[data-act=hideOffer]');
      await q.goto(URL + '#/plan'); await q.waitForTimeout(200);
      check('"Not now" hides the offer for good', await q.locator('.offer').count() === 0);
      await c.close();
    }

    section('v5.7: nothing is lost when the app closes');
    {
      const c = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' }), q = await c.newPage(); q.setDefaultTimeout(8000); q.on('pageerror', e => errors.push(e.message));
      const fresh = async () => { await q.goto('about:blank'); await q.goto(URL); await q.waitForSelector('.week'); }, sess = () => q.evaluate(() => import('./js/db.js').then(m => m.db.all('sessions')));
      await fresh(); await q.click('[data-act=newPlan]'); await q.click('.chip:has-text("Gym")'); await q.click('[data-act=openPicker]'); await q.fill('#pickq', 'Farmers Walk'); await q.locator('.sheet .pick').first().click(); if (await q.locator('.sheet').count()) await q.click('.sheethead [data-act=closePicker]');
      check('Farmers Walk can be chosen; the first time has no target', /First time/.test(await q.locator('.ex2').innerText()));
      await q.click('[data-act=startSession]'); await q.waitForSelector('.setrow');
      const seg = async () => (await q.locator('.exopen .seg button').allInnerTexts()).map(t => t.trim()).join('|'), cols = async () => (await q.locator('.exopen .cols, .exopen .setcols, .exopen .sethead').first().innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
      check('logged as kg total with Distance or Time; no drop sets', await seg() === 'Distance|Time' && /kg total/.test(await q.locator('.exopen').innerText()) && !/Add drop/.test(await q.locator('.exopen').innerText()), await cols());
      const input = (s, f) => q.locator(`.exopen input[data-s="${s}"][data-f="${f}"]`);
      await input(0, 'w').fill('40'); await input(0, 'm').fill('30'); await q.locator('button.done').nth(0).click(); await q.waitForTimeout(100);
      check('no question about reps left', !/Reps left in the tank/.test(await q.locator('.exopen').innerText()));
      await q.click('.exopen .seg button:has-text("Time")'); await input(1, 'w').fill('40'); await input(1, 'sec').fill('130'); await input(1, 'sec').blur();
      check('a set logged in metres keeps its metres on screen after switching to Time', await q.locator('.exopen input[data-s="0"]').nth(1).inputValue() === '30 m');
      check('Time: "130" is 1:30', await input(1, 'sec').inputValue() === '1:30');
      // A number typed and the app left at once.
      await q.waitForTimeout(500); await input(1, 'w').fill('44'); await fresh(); await q.click('.resume'); await q.waitForSelector('.setrow');
      check('a number typed just before the app closes is kept', await input(1, 'w').inputValue() === '44' && await q.locator('.exopen .seg .on').innerText() === 'Time');
      // The database stands still from here on, as when the phone closes the app in the middle of saving.
      await q.evaluate(() => { const real = IDBDatabase.prototype.transaction; IDBDatabase.prototype.transaction = function (s, m) { if (m === 'readwrite') throw new DOMException('closing', 'InvalidStateError'); return real.apply(this, arguments); }; });
      await q.locator('button.done').nth(1).click(); await q.locator('[data-act=finish]').first().click(); await q.waitForSelector('.done1');
      check('the phone refuses to save: the app says so', await q.waitForSelector('.toast:has-text("Not saved yet")').then(() => true, () => false));
      check('and the session really is not in the database yet', (await sess())[0].status === 'active');
      await fresh(); const s = (await sess())[0];
      check('opened again: the session is finished, with its last set', s.status === 'done' && !!s.end && s.entries[0].sets.length === 2 && s.entries[0].sets[1].sec === 90 && await q.locator('.resume').count() === 0, JSON.stringify(s));
      check('and nothing is left waiting', await q.evaluate(() => localStorage.getItem('lrj-held')) === null);
      // A connection that the phone closed by itself is opened again.
      await q.evaluate(() => { const real = IDBDatabase.prototype.transaction; let n = 0; IDBDatabase.prototype.transaction = function () { if (!n++) throw new DOMException('closing', 'InvalidStateError'); return real.apply(this, arguments); }; });
      check('a closed connection is opened again, the change is saved', await q.evaluate(() => import('./js/db.js').then(async m => { await m.db.put('runs', { id: 'x1', date: '2026-12-01T06:00', distKm: 5, durSec: 1800, type: 'Easy' }); return !!(await m.db.get('runs', 'x1')); })));
      await q.evaluate(() => { location.hash = '#/progress'; }); await q.waitForSelector('.phero');
      check('Progress: the heaviest carry, with its distance or time', /44\s*kg/.test((await q.locator('.phero').innerText()).replace(/\s+/g, ' ')) && /44 kg total/.test(await q.locator('.chartbox').first().innerText()) && /× 1:30/.test(await q.locator('.chartbox circle[data-tip]').first().getAttribute('data-tip')), await q.locator('.chartbox').first().innerText());
      await q.evaluate(() => { location.hash = '#/'; }); await q.waitForSelector('.week'); await q.evaluate(id => { location.hash = '#/session/' + id; }, s.id); await q.locator('.exname').first().click();
      check('Records: Heaviest, Farthest, Longest', (await q.locator('table.rec td.r').allInnerTexts()).join('|') === 'Heaviest|Farthest|Longest');
      await q.goBack(); await q.waitForSelector('.momentbtn');
      const tall = Buffer.from(await q.evaluate(() => { const c = document.createElement('canvas'); c.width = 900; c.height = 2000; c.getContext('2d').fillRect(0, 0, 900, 2000); return c.toDataURL('image/png').split(',')[1]; }), 'base64');
      await q.locator('input[data-photo-for]').last().setInputFiles({ name: 'tall.png', mimeType: 'image/png', buffer: tall }); await q.waitForSelector('.moment img'); await q.locator('.moment img').click(); await q.waitForSelector('.viewer .va');
      check('a tall photo in full screen: the buttons stay on the screen', await q.evaluate(() => document.querySelector('.viewer .va').getBoundingClientRect().bottom <= innerHeight + 1));
      await c.close();
    }

    section('v5.7: Replace, skipped exercises and their reach');
    {
      const c = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' }), q = await c.newPage(); q.setDefaultTimeout(8000); q.on('pageerror', e => errors.push(e.message));
      await q.goto(URL + '#/program'); await q.waitForSelector('.pq');
      for (const e of ['machine', 'cable', 'smith', 'bar']) await q.click(`button[data-act=pf][data-k="equip"][data-v="${e}"]`);
      await q.click('button[data-act=createProgram]'); await q.waitForSelector('.progseg');
      const db = async (fn, a) => (await q.evaluateHandle(() => import('./js/db.js').then(m => m.db))).evaluate(fn, a);
      const lock = () => db(async d => (await d.getMeta('program')).lock.g.sessions.map(s => s.items.map(x => x.n)));
      const L0 = await lock(), [X, Y] = [L0[0][1], L0[0][3]];
      // Two finished sessions of Program #1 without X and Y.
      await db(async (d, { names, skip }) => {
        const ex = await d.all('exercises'), id = n => ex.find(e => e.name === n).id, ids = names.map(id);
        for (const i of [1, 2]) { const t = new Date(Date.now() - (9 - i * 3) * 864e5).toISOString().slice(0, 16);
          await d.put('sessions', { id: 'p' + i, start: t, end: t, status: 'done', source: 'app', location: 'Gym', program: { day: 0, dayIds: ids, planned: ids, name: 'x' }, entries: names.filter(n => !skip.includes(n)).map((n, k) => ({ exId: id(n), order: k, note: '', sets: [{ w: 20, r: 10, rL: 10, rR: 10, doneAt: t, drop: [] }, { w: 20, r: 10, rL: 10, rR: 10, doneAt: t, drop: [] }] })) }); }
      }, { names: L0[0], skip: [X, Y] });
      await q.reload(); await q.waitForSelector('.progseg'); await q.click('button[data-act=progDay][data-i="0"]');
      const row = n => q.locator(`.list .row[data-n="${n}"]`), sk = () => q.locator('.skip').count();
      check('skipped twice: every such exercise says so, with Replace; sets and reps stay; no question box', await sk() === 2 && /Skipped last 2 times\s*Replace/.test(await row(X).innerText()) && /2 sets/.test(await row(X).innerText()) && !/Keep|skipped twice/.test(await q.locator('main').innerText()), await row(X).innerText());
      await q.click(`.nm[data-n="${X}"]`);
      check('opened: the word Replace is there once, in the buttons', (await row(X).innerText()).match(/Replace/g).length === 1 && /Skipped last 2 times/.test(await row(X).innerText()));
      await q.goto(URL); await q.waitForSelector('.week'); await q.click('[data-act=newPlan]'); await q.waitForSelector('.ex2'); await q.click('.chip:has-text("Gym")');
      const names = () => q.locator('.ex2 .exname').allInnerTexts(), card = n => q.locator('.ex2', { has: q.locator(`.exname:text-is("${n}")`) });
      check('Plan shows the same quiet line, and no Edit', await sk() === 2 && await q.locator('h2 .link').count() === 0 && /First time|reps/.test(await card(X).innerText()), `${await sk()} ${await q.locator('h2 .link').count()} ${await card(X).allInnerTexts()}`);
      // The four buttons on Plan: this session only.
      const A = L0[0][0];
      await card(A).locator('.exname').click(); await card(A).locator('.btn:has-text("Down")').click();
      check('Plan, Down: one place lower, buttons still open', (await names())[1] === A && await q.locator('.tools').count() === 1);
      await card(A).locator('.btn:has-text("Replace")').click(); const pick = await q.locator('.sheet .pick span:first-child').first().innerText();
      await q.locator('.sheet .pick').first().click(); await q.waitForFunction(() => !document.querySelector('.modal'));
      check('Plan, Replace: changed for this session, the program stays', (await names())[1] === pick && !(await names()).includes(A) && JSON.stringify(await lock()) === JSON.stringify(L0));
      // Replace in the skipped line: the program, and this plan keeps its other changes.
      await card(X).locator('.skip .link').click(); check('the line opens the list in one tap', /^Replace /.test(await q.locator('.sheethead b').innerText()));
      const pick2 = await q.locator('.sheet .pick span:first-child').first().innerText(); await q.locator('.sheet .pick').first().click(); await q.waitForFunction(() => !document.querySelector('.modal'));
      const L1 = await lock(), n1 = await names();
      check('Replace in the skipped line changes the program and this plan; the other change stays', L1[0][1] === pick2 && !L1.flat().includes(X) && n1.includes(pick2) && !n1.includes(X) && n1.includes(pick) && n1.length === L0[0].length && await sk() === 1, n1.join(', '));
      // In a session: Replace behind the three dots, for this session only.
      await q.click('[data-act=startSession]'); await q.waitForSelector('.exopen');
      const ent = () => db(async d => { const s = (await d.all('sessions')).find(s => s.status === 'active'), ex = await d.all('exercises'); return { n: s.entries.map(e => ex.find(x => x.id === e.exId).name), sets: s.entries.map(e => e.sets.length), day: s.program.dayIds.map(i => ex.find(x => x.id === i).name) }; });
      const e0 = await ent(); await q.locator('[data-act=exMore]').first().click();
      check('session: the three dots give the same four buttons', (await q.locator('.tools .btn').allInnerTexts()).map(t => t.trim()).join('|') === 'Up|Down|Replace|Remove');
      await q.click('.tools .btn:has-text("Replace")'); const pick3 = await q.locator('.sheet .pick span:first-child').first().innerText(); await q.locator('.sheet .pick').first().click(); await q.waitForFunction(() => !document.querySelector('.modal')); await q.waitForTimeout(150);
      const e1 = await ent();
      check('session, Replace: that exercise only; the day still counts it; the program stays', e1.n[0] === pick3 && e1.n.length === e0.n.length && e1.day.includes(pick3) && !e1.day.includes(e0.n[0]) && e1.sets[0] === e0.sets[0] && JSON.stringify(await lock()) === JSON.stringify(L1), JSON.stringify(e1));
      const ins = q.locator('.exopen .setrow').first().locator('input'); for (let i = 0; i < await ins.count(); i++) await ins.nth(i).fill('10'); await q.locator('.exopen button.done').first().click(); await q.waitForTimeout(150);
      if (!await q.locator('.tools').count()) await q.locator('[data-act=exMore]').first().click(); await q.click('.tools .btn:has-text("Replace")'); await q.locator('.sheet .pick').first().click(); await q.waitForFunction(() => !document.querySelector('.modal')); await q.waitForTimeout(150);
      const e2 = await ent();
      check('with a set already logged: that set stays, the new exercise comes after it', e2.n[0] === pick3 && e2.sets[0] === 1 && e2.n.length === e1.n.length + 1, JSON.stringify(e2));
      // Done again: the line is gone.
      await db(async (d, y) => { const s = (await d.all('sessions')).find(s => s.status === 'active'); await d.del('sessions', s.id); const ex = (await d.all('exercises')).find(e => e.name === y), t = new Date(Date.now() - 36e5).toISOString().slice(0, 16); await d.put('sessions', { id: 'p3', start: t, end: t, status: 'done', source: 'app', location: 'Gym', entries: [{ exId: ex.id, order: 0, sets: [{ w: 20, r: 10, rL: 10, rR: 10, doneAt: t, drop: [] }] }] }); }, Y);
      await q.goto('about:blank'); await q.goto(URL + '#/program'); await q.waitForSelector('.progseg'); await q.click('button[data-act=progDay][data-i="0"]');
      check('done again, also outside the program: the line is gone', await sk() === 0);
      await q.click(`.nm[data-n="${Y}"]`); await q.click('.tools .btn:has-text("Remove")'); await q.waitForTimeout(300);
      check('Remove asks first, then it leaves every program day', (await q.evaluate(() => window.__dialogs.join(' '))).includes(`Remove ${Y}?`) && !(await lock()).flat().includes(Y));
      await q.click('button[data-act=progEdit]');
      check('both can be brought back in Change answers', await q.locator(`button[data-act=pfUnavoid][data-v="${X}"]`).count() === 1 && await q.locator(`button[data-act=pfUnavoid][data-v="${Y}"]`).count() === 1);
      await q.goto('about:blank'); await q.setViewportSize({ width: 340, height: 700 }); await q.goto(URL + '#/program'); await q.waitForSelector('.progseg'); await q.locator('.list .nm').first().click();
      check('a narrow phone: the four buttons fit, no sideways scroll', await q.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && [...document.querySelectorAll('.tools .btn')].every(b => b.scrollWidth <= b.clientWidth)));
      await c.close();
    }

    section('Overview on screen matches the data');
    {
      // A fresh phone with hand-made sessions and runs, dated relative to today; the screen must show the hand-counted numbers.
      const c = await browser.newContext({ viewport: { width: 400, height: 860 } });
      const q = await c.newPage();
      q.on('pageerror', e => errors.push(e.message));
      await q.goto(URL); await q.waitForSelector('.week');
      await q.evaluate(() => new Promise((res, rej) => {
        const pad = v => String(v).padStart(2, '0');
        const d = (off, hm = '07:00') => { const t = new Date(); t.setDate(t.getDate() + off); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}T${hm}`; };
        const r = indexedDB.open('lift-run-journey');
        r.onsuccess = () => {
          const t = r.result.transaction(['exercises', 'sessions', 'runs'], 'readwrite');
          t.objectStore('exercises').getAll().onsuccess = ev => {
            const id = name => ev.target.result.find(e => e.name === name).id;
            const bench = id('Bench Press (Dumbbell)'), rdl = id('Romanian Deadlift (Dumbbell)'), plank = id('Plank'), bridge = id('Single Leg Glute Bridge');
            const n = (k, set) => Array.from({ length: k }, () => ({ ...set }));
            const ss = t.objectStore('sessions'), rs = t.objectStore('runs');
            ss.put({ id: 'o1', start: d(0), end: d(0, '08:00'), location: 'Home', status: 'done', entries: [{ exId: bench, sets: n(3, { w: 16, r: 10 }) }, { exId: plank, sets: n(2, { sec: 60 }) }] });
            ss.put({ id: 'o2', start: d(-18), end: d(-18, '07:45'), location: 'Offshore', status: 'done', entries: [{ exId: rdl, sets: n(2, { w: 20, r: 10 }) }, { exId: bridge, sets: n(2, { rR: 30, rL: 30 }) }] });
            ss.put({ id: 'o3', start: d(-29), end: null, location: 'Gym', status: 'done', entries: [{ exId: bench, sets: n(1, { w: 16, r: 8 }) }] });
            ss.put({ id: 'o4', start: d(-30), end: d(-30, '08:30'), location: 'Gym', status: 'done', entries: [{ exId: bench, sets: n(2, { w: 16, r: 9 }) }] });
            ss.put({ id: 'o5', start: d(-59), end: d(-59, '07:30'), location: 'Home', status: 'done', entries: [{ exId: rdl, sets: n(1, { w: 18, r: 10 }) }] });
            ss.put({ id: 'o6', start: d(-60), end: d(-60, '08:00'), location: 'Home', status: 'done', entries: [{ exId: bench, sets: n(5, { w: 14, r: 10 }) }] });
            rs.put({ id: 'q1', date: d(-1, '06:00'), type: 'Easy', distKm: 6, durSec: 2880, location: 'Home' });
            rs.put({ id: 'q2', date: d(-13, '06:00'), type: 'Easy', distKm: 4, durSec: 1800, location: 'Offshore' });
            rs.put({ id: 'q3', date: d(-27, '06:00'), type: 'Tempo', distKm: 5, durSec: 1500, location: 'Offshore' });
            rs.put({ id: 'q4', date: d(-39, '06:00'), type: 'Easy', distKm: 5, durSec: 2500, location: 'Home' });
          };
          t.oncomplete = res; t.onerror = rej;
        };
      }));
      await q.reload(); await q.waitForSelector('.week');
      await q.click('.tabbar a:has-text("Progress")'); await q.click('.tabs button:has-text("Overview")'); await q.waitForSelector('.ov');
      // The four numbers on top (Sets, Sessions, Time, Km) and the plain rows below, as "value|change".
      const cells = () => q.locator('.cell').evaluateAll(cs => cs.map(c => `${c.querySelector('b').textContent}|${c.querySelector('em')?.textContent ?? ''}`));
      const rowsOf = () => q.locator('.kv').evaluateAll(cs => Object.fromEntries(cs.map(c => [c.firstElementChild.textContent, `${c.querySelector('b').textContent}|${c.querySelector('em')?.textContent ?? ''}`])));
      const top = await cells(), kv = await rowsOf();
      check('screen: working sets 6 (+3), sessions 3 (+1), time 1h 45m (−15m), 15 km (+10)', top.join(' ; ') === '6|+3 ; 3|+1 ; 1h 45m|−15m ; 15|+10', top.join(' ; '));
      check('screen: runs 3 (+2), 15 km (+10), easy pace 7:48 (32 s faster)', kv.Runs === '3|+2' && kv.Distance === '15 km|+10' && kv['Easy pace'] === '7:48 /km|32 s faster', JSON.stringify(kv));
      const groups = await q.locator('.mg[data-g]').evaluateAll(ms => ms.map(m => `${m.dataset.g}=${m.querySelector('b').textContent}`));
      check('screen: muscle groups Legs 4, Chest 4, Core 2 (glute bridge and plank included)', groups.join(',') === 'Legs=4,Back=0,Chest=4,Shoulders=0,Arms=0,Core=2', groups.join(','));
      const change = await q.locator('.mg').evaluateAll(ms => Object.fromEntries(ms.map(m => [m.dataset.g || m.dataset.loc, +m.querySelector('em').dataset.d])));
      check('screen: change per muscle group (before: Chest 2, Legs 1)', change.Legs === 3 && change.Chest === 2 && change.Core === 2 && change.Back === 0, JSON.stringify(change));
      const heads = (await q.locator('.ov h2').allInnerTexts()).map(t => t.replace(/\s+/g, ' '));
      check('screen: titles say what stands out (Legs up the most; Offshore and Home)', heads[0] === 'Legs are up the most' && heads[1] === 'Offshore and Home where you trained', heads.join('|'));
      const places = await q.locator('.mg[data-loc]').evaluateAll(ms => ms.map(m => `${m.dataset.loc} ${m.querySelector('b').textContent} ${m.querySelector('em').textContent}`));
      check('screen: places Home 2 (same), Gym 1 (same), Offshore 3 (+3)', places.join(' | ') === 'Home 2 same | Gym 1 same | Offshore 3 +3', places.join(' | '));
      // The big number, the end of the line, and the total are one number, for every choice.
      for (const [k, want] of [['sets', '6'], ['sessions', '3'], ['km', '15']]) {
        await q.click(`.cell[data-k=${k}]`);
        const got = await q.evaluate(() => { const t = [...document.querySelectorAll('.ov svg.chart text.end')].map(e => e.textContent), tip = [...document.querySelectorAll('.ov circle[data-tip]')].at(-1).dataset.tip; return { hero: document.querySelector('.ov .hero-n').getAttribute('aria-label'), end: t[0], cell: document.querySelector('.cell.on b').textContent, tip: /<b>(.*?)<\/b>/.exec(tip)[1] }; });
        check(`Overview ${k}: big number = end of the line = total (${want})`, Object.values(got).every(v => v === want), JSON.stringify(got));
      }
      await q.click('[data-name=ovDays][data-val="90"]');
      const top3 = await cells();
      check('3 months: working sets 14, sessions 6', top3[0].startsWith('14|') && top3[1].startsWith('6|'), top3.join(' ; '));
      check('3 months with 61 days of training: no comparison yet, the same person has one for 1 month', top3.every(t => t.endsWith('|')) && /Your first comparison is on \d+ \w{3}/.test(await q.locator('.ovn').innerText()));
      await c.close();
    }
    section('New here: first weights and first month (v5.4)');
    {
      // Trains the same every 3 days since day 1. On day 59 nothing may look like a rise; on day 60 the comparison is there.
      const fresh = async days => {
        const c = await browser.newContext({ viewport: { width: 360, height: 800 } }), q = await c.newPage();
        q.setDefaultTimeout(8000); q.on('pageerror', e => errors.push(e.message));
        await q.goto(URL); await q.waitForSelector('.week');
        if (days) {
          await q.evaluate(days => new Promise(res => { const r = indexedDB.open('lift-run-journey'); r.onsuccess = () => {
            const t = r.result.transaction(['exercises', 'sessions', 'runs'], 'readwrite'), pad = v => String(v).padStart(2, '0');
            t.objectStore('exercises').getAll().onsuccess = ev => { const id = ev.target.result.find(e => e.name === 'Bench Press (Dumbbell)').id;
              for (let i = days - 1; i >= 0; i -= 3) { const x = new Date(); x.setDate(x.getDate() - i); const d = `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
                t.objectStore('sessions').put({ id: `n${i}`, start: `${d}T06:00`, end: `${d}T07:00`, location: 'Home', status: 'done', entries: [{ exId: id, order: 0, sets: [{ w: 12, r: 10 }, { w: 12, r: 10 }] }] });
                t.objectStore('runs').put({ id: `m${i}`, date: `${d}T05:00`, type: 'Easy', distKm: 5, durSec: 2400, location: 'Home' }); } };
            t.oncomplete = res; }; }), days);
          await q.reload(); await q.waitForSelector('.week');
        }
        await q.goto(URL + '#/progress'); await q.click('.tabs button:has-text("Overview")'); await q.waitForSelector('.ov');
        return { c, q, text: async () => (await q.locator('.ov').innerText()).replace(/\s+/g, ' '), marks: () => q.locator('.ov em, .ov .mg s, .ov .key i').count(), ends: () => q.locator('.ov svg.chart text.end').count() };
      };
      const [none, d45, d59, d60] = await Promise.all([0, 45, 59, 60].map(fresh));
      check('nothing logged: friendly, no date, no "same"', /Nothing logged in these days yet/.test(await none.text()) && await none.q.locator('.ovn').count() === 0 && await none.marks() === 0);
      const t45 = await d45.text();
      check('day 45: only this period (20 sets), one line, no change anywhere, and the date of the first comparison', /20 working sets in 30 days Your first comparison is on \d+ \w{3}/.test(t45) && !/more|fewer|before|up the most/i.test(t45) && await d45.marks() === 0 && await d45.ends() === 1, t45.slice(0, 200));
      check('day 59: still no comparison, date is tomorrow', await d59.marks() === 0 && await d59.q.evaluate(() => { const x = new Date(); x.setDate(x.getDate() + 1); return document.querySelector('.ovn').textContent.endsWith(` ${x.getDate()} ${x.toLocaleString('en', { month: 'short' })}`); }));
      check('day 60: compared, and the same training reads as the same', /the same as the 30 days before/.test(await d60.text()) && await d60.ends() === 2 && await d60.q.locator('.ovn').count() === 0 && await d60.marks() > 10, (await d60.text()).slice(0, 160));
      await d60.q.click('[data-name=ovDays][data-val="90"]');
      check('day 60, 3 months: no comparison before day 180', await d60.marks() === 0 && await d60.q.locator('.ovn').count() === 1);
      check('a chart point without a comparison says only its own number', !/before/.test(await d60.q.locator('.ov circle[data-tip]').last().getAttribute('data-tip')));
      check('new person: Overview fits a 360 px screen', await d45.q.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      for (const x of [d45, d59, d60]) await x.c.close();
      // The first plan: how to choose a weight, in each exercise's own range; never a made-up number.
      const q = none.q;
      await q.goto(URL + '#/plan'); await q.click('button[data-act=addPlanEx], button:has-text("Add exercise")'); await q.waitForSelector('[data-act=pick]');
      const FIRST = { 'Goblet Squat': 'First time: pick a weight you can lift 8–12 times.', 'Push Up': 'First time: aim for 8–12 clean reps.', Plank: 'First time: just log what you do.', Clamshell: 'First time: just log what you do.' };
      for (const n of Object.keys(FIRST)) await q.locator('[data-act=pick]', { has: q.locator(`span:text-is("${n}")`) }).first().click();
      await q.click('.sheethead [data-act=closePicker]'); await q.waitForSelector('.ex2');
      const seen = await q.locator('.ex2').evaluateAll(es => Object.fromEntries(es.map(e => [e.querySelector('.h').innerText.trim(), e.querySelector('.m span').textContent])));
      check('Plan, first time: weight, bodyweight, hold and mobility each say the right thing', Object.entries(FIRST).every(([n, t]) => seen[n] === t), JSON.stringify(seen));
      await q.click('button:has-text("Home")'); await q.click('button:has-text("Start session")'); await q.waitForSelector('.exopen');
      check('the open exercise says it too, and the fields stay empty', (await q.locator('.exopen .tg').innerText()) === FIRST['Goblet Squat'] && await q.locator('.exopen input').evaluateAll(xs => xs.every(x => !x.value)));
      await none.c.close();
    }
    section('Design v5.0');
    {
      // A fresh phone with hand-made history: Lat Pulldown 70 kg × 8 and Push Up last week, plus an old session five months back.
      const c = await browser.newContext({ viewport: { width: 360, height: 800 } });
      const q = await c.newPage(); q.setDefaultTimeout(8000);
      q.on('pageerror', e => errors.push(e.message));
      await q.goto(URL); await q.waitForSelector('.week');
      check('empty app: Home, History and Progress open with a friendly line', /Your first session or run shows up here/.test(await q.locator('main').innerText())
        && (await q.goto(URL + '#/history'), await q.waitForTimeout(150), /Nothing logged yet/.test(await q.locator('main').innerText()))
        && (await q.goto(URL + '#/progress'), await q.waitForTimeout(150), /Log a few sessions/.test(await q.locator('main').innerText())));
      const LP = 'Lat Pulldown (Cable)', CR = 'Seated Cable Row', BP = 'Bench Press (Dumbbell)';
      await q.evaluate(([LP, CR, BP]) => new Promise((res, rej) => {
        const pad = v => String(v).padStart(2, '0');
        const d = (off, hm) => { const t = new Date(); t.setDate(t.getDate() + off); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}T${hm}`; };
        const r = indexedDB.open('lift-run-journey');
        r.onsuccess = () => {
          const t = r.result.transaction(['exercises', 'sessions'], 'readwrite');
          t.objectStore('exercises').getAll().onsuccess = ev => {
            const id = n => ev.target.result.find(e => e.name === n).id, ss = t.objectStore('sessions'), two = o => [{ ...o }, { ...o }];
            const all = [{ exId: id(LP), order: 0, sets: two({ w: 70, r: 8 }) }, { exId: id(CR), order: 1, sets: two({ w: 40, r: 8 }) }, { exId: id(BP), order: 2, sets: [{ w: 16, r: 8 }] }];
            ss.put({ id: 'v1', start: d(-8, '07:00'), end: d(-8, '07:50'), location: 'Home', status: 'done', entries: all });
            ss.put({ id: 'v2', start: d(-9, '07:00'), end: d(-9, '07:50'), location: 'Home', status: 'done', entries: all, program: { day: 0, name: 'Upper & Arms', planned: [], dayIds: [] } });
            for (const [i, off] of [-40, -75, -110, -150].entries()) ss.put({ id: `old${i}`, start: d(off, '07:00'), end: d(off, '07:40'), location: 'Gym', status: 'done', entries: [{ exId: id(BP), order: 0, sets: [{ w: 14, r: 8 }] }] });
          };
          t.oncomplete = res; t.onerror = rej;
        };
      }), [LP, CR, BP]);
      await q.goto(URL + '#/history'); await q.reload(); await q.waitForSelector('.month');
      const title = id => q.locator(`a[href="#/session/${id}"] .t b`).innerText();
      check('History: a program session has the name of its day; others are named by the muscles trained most', await title('v2') === 'Upper & Arms' && await title('v1') === 'Back & Chest', `${await title('v2')} / ${await title('v1')}`);
      const n0 = await q.locator('.rows .rr').count(), m0 = await q.locator('.month').count();
      while (await q.locator('[data-act=histMore]').count()) await q.click('[data-act=histMore]');
      check('History: three months first, "Show earlier" brings the rest, nothing lost', m0 === 3 && n0 < 6 && await q.locator('.rows .rr').count() === 6, `${m0} months, ${n0} → ${await q.locator('.rows .rr').count()} rows`);

      const start = async (...names) => {
        await q.click('.tabbar a:has-text("Home")'); await q.waitForSelector('.week'); await q.click('button[data-act=newPlan]');
        await q.click('button[data-act=openPicker]');
        for (const n of names) { await q.fill('#pickq', n); await q.locator('.pick', { hasText: n }).first().click(); }
        await q.click('button[data-act=closePicker]'); await q.click('.chip[data-name=location][data-val=Home]'); await q.click('button[data-act=startSession]'); await q.waitForSelector('.shead');
      };
      const type = async (e, si, w, r) => { const i = q.locator(`.setrow input[data-e="${e}"][data-s="${si}"]`); await i.nth(0).fill(String(w)); await i.nth(1).fill(String(r)); };
      // Ticks a set, and says how far its row moved on the screen (cards above may fold).
      const tick = (e, si) => q.evaluate(([e, si]) => { const f = () => document.querySelector(`button.done[data-e="${e}"][data-s="${si}"]`), y = () => f().closest('.setrow').getBoundingClientRect().top; f().scrollIntoView({ block: 'center' }); const a = y(); f().click(); return window.scrollY > 0 ? Math.abs(y() - a) : 0; }, [e, si]);
      const right = i => q.locator(`.exrow[data-e="${i}"] .rt`).evaluate(r => `${r.textContent.trim()}${r.querySelector('.tk svg') ? '✓' : ''}`);
      const plate = () => q.evaluate(() => [...document.querySelectorAll('.shead .bar .R i')].map(i => (i.querySelector('u') ? parseFloat(i.querySelector('u').style.height) : 0)));
      await start(LP, CR, BP);
      check('session: the first exercise is open, the others are one row with an empty right side', await q.locator('.exopen').count() === 1 && await q.locator('.exrow').count() === 2 && await right(1) === '' && await right(2) === '');
      check('session: one plate per exercise, all empty', (await plate()).join() === '0,0,0');
      await type(0, 0, 75, 8); await tick(0, 0);
      check('session: one of two sets done → that plate is half full', (await plate()).join() === '50,0,0', (await plate()).join());
      await tick(0, 1);
      check('a finished exercise stays open (reps in tank, note), and the next one opens below', await q.locator('.exopen').count() === 2 && await q.locator('.exopen').first().locator('.rir').count() === 1 && (await plate())[0] === 100);
      await q.locator('.exopen').first().locator('.rir .chip', { hasText: /^1$/ }).click();
      await q.locator('textarea[data-e="0"]').fill('felt strong');
      await q.locator('.exopen').first().locator('.addrow [data-act=addDrop]').click();
      const dr = q.locator('.setrow.drop input[data-e="0"]'); await dr.nth(0).fill('50'); await dr.nth(1).fill('6');
      await type(1, 0, 40, 8); const moved = await tick(1, 0);
      check('first set of the next exercise → the finished one folds to one row: result, drop set, "New best" and a tick', await q.locator('.exrow[data-e="0"]').count() === 1 && await right(0) === 'New best✓' && /75 × 8[\s\S]*50×6/.test(await q.locator('.exrow[data-e="0"] .sl').innerText()), await q.locator('.exrow[data-e="0"]').innerText().catch(() => 'not folded'));
      check('the row you tapped stays under your finger when a card above folds', moved < 2, `${moved} px`);
      check('the tick reads "2 of 2 sets done" for screen readers', await q.locator('.exrow[data-e="0"] .tk').getAttribute('aria-label') === '2 of 2 sets done');
      await q.click('.exopen [data-act=exOpen][data-e="1"]');
      check('folded halfway: "1 of 2"', await right(1) === '1 of 2', await right(1));
      await q.click('.exrow[data-e="1"]'); await q.click('.exrow[data-e="0"]');
      const card0 = q.locator('.exopen').first();
      check('opened again: reps in tank, note and drop set are still there', await card0.locator('.rir .chip.on').innerText() === '1' && await card0.locator('textarea').inputValue() === 'felt strong' && await card0.locator('.setrow.drop').count() === 1);
      await type(1, 1, 40, 8); await tick(1, 1); await type(2, 0, 16, 8); await tick(2, 0);
      check('opened by hand stays open when you move on', await q.locator('.exopen [data-act=exOpen][data-e="0"]').count() === 1);
      check('session fits a 360 px phone', await q.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const ackOf = async () => { await q.click('.shead [data-act=finish]'); await q.waitForSelector('.done1'); return (await q.locator('.done1 h1').innerText()).replace(/\s+/g, ' ').trim(); };
      let line = await ackOf();
      check('one record → the line names it: "Lat Pulldown, up 5 kg."', line === 'Lat Pulldown, up 5 kg.', line);
      check('Finish page: one plate per exercise, the record plate is bright', await q.locator('.bar.big .R i').count() === 3 && await q.locator('.bar.big .R i.pb').count() === 1);
      check('muscle map opens on the side trained most (back)', await q.locator('[data-name=mview].on').innerText() === 'Back');
      await q.click('[data-name=mview][data-val=front]');
      check('the side you choose wins', await q.locator('[data-name=mview].on').innerText() === 'Front');
      check('Finish page fits a 360 px phone', await q.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const lay = () => q.evaluate(() => { scrollTo(0, 0); const b = document.querySelector('.sticky .btn')?.getBoundingClientRect(); return { tabs: document.querySelectorAll('.tabbar').length, gap: b ? Math.round(innerHeight - b.bottom) : null, x: Math.round(document.querySelector('.back svg').getBoundingClientRect().left) }; });
      const fin = await lay();
      check('Finish page: no tab bar, Done sits alone at the bottom', fin.tabs === 0 && fin.gap >= 10 && fin.gap <= 24, JSON.stringify(fin));
      check('big numbers start at the left edge, also when they begin with a 1, and stand like plain text after the roll', await q.evaluate(async () => {
        const v = document.querySelector('.pb1 .v'), base = document.querySelector('.pb1 .n').getBoundingClientRect().left;
        v.innerHTML = '<span id="t">12</span>'; const plain = document.getElementById('t').getBoundingClientRect().width;
        v.innerHTML = '<span class="odo">' + [...'12'].map(c => `<span class="c"><span class="gz">${c}</span><span class="s"><i>${c}</i></span></span>`).join('') + '</span>';
        const g = [...v.querySelectorAll('.gz')].map(e => e.getBoundingClientRect());
        return Math.abs(g[0].left - base) < 1 && Math.abs(g[1].right - g[0].left - plain) < 1.5;
      }));
      await q.click('button[data-act=runDone]'); await q.waitForSelector('.week');
      const wkN = await q.locator('.week .hero-n').getAttribute('aria-label');
      check('Home after Finish: the number rolls to the new total, once', await q.locator('.week .odo').count() === 1 && +wkN >= 5);
      await q.click('.tabbar a:has-text("History")'); await q.waitForSelector('.month'); await q.click('.tabbar a:has-text("Home")'); await q.waitForSelector('.week');
      check('Home opened again: same number, no roll', await q.locator('.week .odo').count() === 0 && (await q.locator('.week .hero-n').innerText()) === wkN);
      await start(LP, CR); await type(0, 0, 80, 8); await tick(0, 0); await openEx(q, 1); await type(1, 0, 45, 8); await tick(1, 0);
      line = await ackOf();
      check('several records → "2 personal bests."', line === '2 personal bests.' && await q.locator('.pb1').count() === 2, line);
      await q.emulateMedia({ reducedMotion: 'reduce' });
      await q.click('button[data-act=runDone]'); await q.waitForSelector('.week');
      check('"Reduce motion": nothing animates, and the number is right', await q.evaluate(() => document.getAnimations().length === 0) && await q.locator('.week .hero-n').getAttribute('aria-label') === String(+wkN + 2), await q.locator('.week .hero-n').getAttribute('aria-label'));
      await start(BP); await type(0, 0, 14, 5); await tick(0, 0); line = await ackOf();
      check('no record → a kind line without a claim', /^(Done\. Every session counts\.|You nailed it\.)$/.test(line) && await q.locator('.pb1').count() === 0, line);
      await q.click('[data-act=runDone]'); await q.waitForSelector('.week');
      // Finish, then Android closes the app before Home was seen: the next opening still counts up, once, from a visible 0.
      await q.evaluate(() => localStorage.setItem('lrj-roll', JSON.stringify({ wk: 'old week', from: 0 }))); await q.reload(); await q.waitForSelector('.week');
      check('Home does not count up for another week', await q.locator('.week .odo').count() === 0);
      await start(BP); await type(0, 0, 14, 8); await tick(0, 0); await q.click('.shead [data-act=finish]'); await q.waitForSelector('.done1');
      const q2 = await c.newPage(); await q.close(); await q2.goto(URL); await q2.waitForSelector('.week');
      check('app closed after Finish: Home still counts up, in mint', await q2.locator('.week .hero-n.counting .odo').count() === 1);
      await q2.reload(); await q2.waitForSelector('.week');
      check('and only once', await q2.locator('.week .odo').count() === 0);
      for (const [h, bare] of [['#/plan', true], ['#/run/new', true], ['#/history', false], ['#/program', false]]) { await q2.goto(URL + h); await q2.waitForTimeout(80); check(`${h}: ${bare ? 'its button instead of the tab bar' : 'tab bar'}`, (await q2.locator('.tabbar').count() === 0) === bare && (await q2.locator('.sticky').count() === 1) === bare); }
      const small = [];
      for (const h of ['#/', '#/history', '#/progress', '#/more', '#/plan', '#/run/new']) { await q2.goto(URL + h); await q2.waitForTimeout(80); small.push(...await q2.evaluate(() => [...document.querySelectorAll('#app *')].filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && !e.closest('.hero-n,svg')).map(e => getComputedStyle(e).fontSize).filter(f => parseFloat(f) < 12 || !Number.isInteger(parseFloat(f))))); }
      check('text is never smaller than 12 px and always a whole size', small.length === 0, [...new Set(small)].join());
      await c.close();
    }
    check('no console errors', errors.length === 0, errors.join(' | '));
    check('no browser confirm/alert pop-ups anywhere (styled dialogs only)', dialogs.length === 0, dialogs.join(' | '));
  } finally {
    await browser.close();
    srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

unitTests();
await cloudTests();
await browserTests();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
