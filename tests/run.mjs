// Release tests for Lift Run Journey. Run before every pull request:  node tests/run.mjs
// Needs Node 18+ and Playwright with Chromium (see tests/README.md). Uses only fake data (tests/fixtures.mjs).
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { sampleHevyCsv, cardioHevyCsv, OFFSHORE_PERIOD } from './fixtures.mjs';
import { convertHevy } from '../js/hevy.js';
import { recommend, workingSets, entryBest, heaviestSet, setsLine, sessionVerdict, pbSets, runVerdict, targetHits } from '../js/recommend.js';
import { classify, STARTER, ADDED_V24, ADDED_V213, ADDED_V30, ADDED_V44 } from '../js/seed.js';
import { searchExercises, typoDistance } from '../js/search.js';
import { musclesOf, MUSCLE_NAMES, MUSCLE_MAP } from '../js/muscles.js';
import * as PG from '../js/program.js';
import { parseDur, fmtDur, parseRest } from '../js/util.js';
import { muscleVolume } from '../js/muscles.js';
import { niceAxis } from '../js/charts.js';
import { overview, periods, whereLabel } from '../js/overview.js';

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
  check('13.5–17.5 kg → 13, 14 … 18', niceAxis(13.5, 17.5).ticks.join() === '13,14,15,16,17,18', niceAxis(13.5, 17.5).ticks.join());
  check('one value (9 kg) → 8, 9, 10', niceAxis(9, 9).ticks.join() === '8,9,10');
  check('bars start at 0 with round steps', niceAxis(0, 33).ticks.join() === '0,10,20,30,40', niceAxis(0, 33).ticks.join());
  check('every tick is a whole number', [[13.2, 17.8], [0.5, 1.1], [62.3, 71.9], [-14, 9], [40, 160]].every(([a, b]) => niceAxis(a, b).ticks.every(Number.isInteger)));
  check('pace axis steps of 15/30 s (6:57–7:43 → 6:45 … 7:45)', niceAxis(417, 463, [5, 10, 15, 30, 60, 120]).ticks.join() === '405,420,435,450,465', niceAxis(417, 463, [5, 10, 15, 30, 60, 120]).ticks.join());

  section('Exercise search');
  const lib = [...new Set([...STARTER, ...ADDED_V24])].map(n => ({ ...classify(n), id: n }));
  const mm = x => Object.entries(musclesOf(x) || {}).filter(([, v]) => v >= 0.5).map(([k]) => MUSCLE_NAMES[k]);
  const find = q => { const r = searchExercises(lib, q, mm); return { m: r.matches.map(x => x.name), s: r.suggestions.map(x => x.ex.name), why: r.suggestions.map(x => x.why) }; };
  let f = find('bencg press');
  check('typo "bencg press" → Did you mean Bench Press (Dumbbell)', f.m.length === 0 && f.s[0] === 'Bench Press (Dumbbell)', JSON.stringify(f));
  f = find('hamstring curl');
  check('"hamstring curl" → Lying and Seated Leg Curl (Hamstrings), not RDL', f.s.includes('Lying Leg Curl (Machine)') && f.s.includes('Seated Leg Curl (Machine)') && !f.s.some(n => /Romanian/.test(n)) && f.why.includes('Hamstrings'), JSON.stringify(f));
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
    if (p.endsWith('/')) p += 'index.html';
    const f = path.join(ROOT, p);
    if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise(r => srv.listen(0, '127.0.0.1', () => r(srv)));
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
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  const dialogs = [];
  p.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
  const offsite = [], fontsLoaded = new Set();
  ctx.on('request', r => { const u = r.url(); if (!u.startsWith(URL) && !u.startsWith('data:') && !u.startsWith('blob:')) offsite.push(u); if (/\.woff2$/.test(u)) fontsLoaded.add(u.slice(URL.length)); });
  const where = async () => { await p.waitForTimeout(250); const u = p.url(); return u.startsWith(URL) ? '#' + (u.split('#')[1] || '/') : 'LEFT APP'; };
  const back = async () => { await p.goBack().catch(() => {}); return where(); };
  const tab = name => p.click(`.tabbar a:has-text("${name}")`);
  // A big test photo (2400 × 1800 PNG), drawn in the page, to check that photos are shrunk before saving.
  const testPhoto = async () => ({ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from((await p.evaluate(() => { const c = document.createElement('canvas'); c.width = 2400; c.height = 1800; const g = c.getContext('2d'); for (let i = 0; i < 60; i++) { g.fillStyle = `hsl(${i * 6},60%,${30 + (i % 5) * 8}%)`; g.fillRect((i * 97) % 2400, (i * 53) % 1800, 400, 300); } return c.toDataURL('image/png'); })).split(',')[1], 'base64') });
  // The line after Finish must have no box and must not be cut off, for every kind (best / nailed / done).
  const ackLooksRight = () => p.evaluate(() => { const a = document.querySelector('.ack'), b = a && a.querySelector('.big'); if (!a || !b) return 'missing'; const cs = getComputedStyle(a); return cs.backgroundColor === 'rgba(0, 0, 0, 0)' && cs.borderTopWidth === '0px' && a.scrollHeight <= a.clientHeight + 1 && a.getBoundingClientRect().bottom >= b.getBoundingClientRect().bottom ? 'ok' : `bg ${cs.backgroundColor} h ${a.clientHeight}/${a.scrollHeight}`; });

  try {
    await p.goto('about:blank');
    await p.goto(URL); await p.waitForSelector('.hero');

    section('Home');
    check('logo is the largest element at the top', await p.evaluate(() => { const i = document.querySelector('.hero img'); return i && i.getBoundingClientRect().width >= 96; }));
    check('daily line shown', (await p.locator('.poster .q').innerText()).length > 5);
    check('Home has no opening animation', await p.evaluate(() => document.getAnimations().length === 0 && !document.querySelector('.home.intro')));
    const btns = (await p.locator('.cta .btn').allInnerTexts()).map(t => t.replace(/\s+/g, ' ').trim());
    const colors = await p.evaluate(() => { const v = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim().toLowerCase(); return { run: v('--run'), home: v('--home'), gym: v('--gym'), off: v('--off'), accent: v('--accent'), btn: getComputedStyle(document.querySelector('.cta .btn.run .go')).color }; });
    check('colour rule: green lift, blue run, Home/Gym/Offshore all different from both', colors.run === '#6ea8fe' && colors.accent === '#5fd0a6' && ![colors.run, colors.accent].some(c => [colors.home, colors.gym, colors.off].includes(c)), JSON.stringify(colors));
    check('Run button arrow is blue', colors.btn === 'rgb(110, 168, 254)', colors.btn);
    const sel = await p.evaluate(() => ({ text: getComputedStyle(document.querySelector('.wk b')).userSelect, body: getComputedStyle(document.body).userSelect }));
    check('tapping text does not select it (no Touch to Search pop-up)', sel.text === 'none' && sel.body === 'none', JSON.stringify(sel));
    check('Home: no "last 30 days" line, so the top stays calm', !/last 30 days/.test(await p.locator('main').innerText()));
    check('Home hero: working sets this week, with a Mon–Sun strip', /^working sets?$/.test(await p.locator('.wkhero span').innerText()) && /^\d+$/.test(await p.locator('.wkhero b').innerText()) && await p.locator('.wkdays > div').count() === 7);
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
    const recentRows = await p.locator('.recent-home .rr').count();
    check('Home Recent shows at most 5 short rows', recentRows > 0 && recentRows <= 5, String(recentRows));
    check('Recent rows are one-line summaries', /exercises? · \d+ sets?|km · /.test(await p.locator('.recent-home').innerText()));
    await p.click('.hh a:has-text("See all")');
    check('"See all" opens History', await where() === '#/history');

    section('Plan and log a session');
    await tab('Home'); await p.click('button[data-act=newPlan]');
    await p.click('button.chip:has-text("Offshore")');
    check('offshore note about sleep', await p.locator('text=sleep is recorded').count() === 1);
    await p.click('text=+ Add exercise');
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
    await p.click('text=+ Add exercise');
    for (const n of ['Bench Press (Dumbbell)', 'Concentration Curl']) await p.locator('.pick', { hasText: n }).first().click();
    await p.click('button[data-act=closePicker]');
    const targets = await p.locator('.target').allInnerTexts();
    check('targets shown for planned exercises', targets.length === 2 && targets.every(t => /kg/.test(t)), targets.join(' | '));
    await p.click('button:has-text("Start")');
    const bench = p.locator('.ex').nth(0), curl = p.locator('.ex').nth(1);
    await bench.locator('button.done').nth(0).click(); await p.waitForTimeout(1100);
    await bench.locator('.setrow').nth(1).locator('input').first().fill('99');
    await bench.locator('button.done').nth(1).click();
    check('PB badge on the set during the session', /heaviest ever/.test(await bench.locator('.pbnote').innerText().catch(() => '')));
    check('Personal best toast', await p.locator('.toast', { hasText: 'Personal best · 99 kg' }).count() === 1, (await p.locator('.toast').allInnerTexts()).join(' | '));
    await bench.locator('.rir button.chip', { hasText: /^1$/ }).click();
    await curl.locator('button.done').nth(0).click();
    await curl.locator('button[data-act=addDrop]').first().click();
    const dropInputs = curl.locator('.setrow.drop input');
    check('drop set on a unilateral exercise has kg, R and L', await dropInputs.count() === 3);
    await dropInputs.nth(0).fill('8'); await dropInputs.nth(1).fill('6'); await dropInputs.nth(2).fill('5');
    check('no measured rest under the sets any more', await p.locator('.setmeta .muted').count() === 0);
    check('each exercise has Rest 2:00 chosen by default', await p.locator('.restrow').count() === 2 && (await bench.locator('.chips.rest .chip.on').innerText()) === '2:00' && /Default 2:00/.test(await bench.locator('.restnote').innerText()));
    await curl.locator('.chips.rest .chip', { hasText: '3:00' }).click();
    check('rest can be changed per exercise', (await curl.locator('.chips.rest .chip.on').innerText()) === '3:00' && (await bench.locator('.chips.rest .chip.on').innerText()) === '2:00');
    await bench.locator('.chips.rest .chip', { hasText: 'Custom' }).click();
    await bench.locator('input.restin').fill('230');
    await bench.locator('.chips.rest .chip', { hasText: 'Custom' }).click();
    check('custom rest "230" → 2:30', (await bench.locator('.chips.rest .chip.on').innerText()) === '2:30', await bench.locator('.chips.rest .chip.on').innerText());
    await bench.locator('.chips.rest .chip', { hasText: '2:00' }).click();
    check('Back from a session goes Home with a Resume card', await back() === '#/' && await p.locator('.card.resume').count() === 1);
    await p.click('.card.resume'); await p.click('button:has-text("Finish")');
    await p.waitForSelector('.musclemap');
    check('summary shows the muscle map without numbers', !/\bsets?\b/.test(await p.locator('.musclemap').textContent()));
    const ackText = await p.locator('.ack .big').innerText().catch(() => '');
    check('positive line after Finish', ['You beat it today.', 'You nailed it.', 'Done. Every session counts.'].includes(ackText), ackText);
    check('Personal best card after Finish', /Bench Press[\s\S]*99 kg[\s\S]*was /.test(await p.locator('.pbcard').innerText().catch(() => '')));
    const ackFirst = await ackLooksRight();
    check('line after Finish has no box and is not cut off', ackFirst === 'ok', ackFirst);
    check('line sits above the muscle map', await p.evaluate(() => { const a = document.querySelector('.ack'), m = document.querySelector('.musclemap'); return !!a && !!m && (a.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING) > 0; }));
    const restLines = await p.locator('.card.ex .restline').allInnerTexts();
    check('session shows rest per exercise (2:00 and 3:00)', restLines.join('|') === 'Rest 2:00|Rest 3:00', restLines.join('|'));
    check('summary keeps the drop set (R/L)', (await p.locator('main').innerText()).includes('8×R6/L5'));
    const vcols = await p.locator('.verdict').evaluateAll(vs => vs.map(v => getComputedStyle(v).color));
    const okCols = await p.evaluate(() => { const c = s => { const d = document.createElement('span'); d.style.color = s; document.body.appendChild(d); const v = getComputedStyle(d).color; d.remove(); return v; }; return [c('var(--accent)'), c('var(--muted)')]; });
    check('target lines are green or grey only (no red/orange)', vcols.length > 0 && vcols.every(x => okCols.includes(x)), vcols.join(','));
    section('Optional photo');
    check('no photo: only a small "Add photo" button, no empty space', await p.locator('.momentbtn').count() === 1 && await p.locator('.moment').count() === 0);
    check('Delete is labelled "Delete session", apart from Edit sets', (await p.locator('.sessactions .dellink').innerText()) === 'Delete session' && await p.locator('.sessactions .btn').innerText() === 'Edit sets');
    const finishedId = (await where()).split('/')[2];
    await p.setInputFiles('input[data-photo-for]', await testPhoto());
    await p.waitForSelector('.moment img');
    const shot = await p.evaluate(() => { const i = document.querySelector('.moment img'); return { src: i.src.slice(0, 23), bytes: Math.round((i.src.length - i.src.indexOf(',') - 1) * 3 / 4), w: i.naturalWidth, h: i.naturalHeight }; });
    check('photo is shrunk on the phone (JPEG, ≤1080 px, small)', shot.src === 'data:image/jpeg;base64,' && Math.max(shot.w, shot.h) === 1080 && shot.bytes < 300000, JSON.stringify(shot));
    check('with a photo: no "Add photo" button and no Change/Remove next to it', await p.locator('.momentbtn').count() === 0 && !/Change|Remove/.test(await p.locator('.moment').innerText()));
    await p.click('.momentimg');
    check('tap the photo → full screen with Change photo and Remove photo', await p.locator('.viewer img').count() === 1 && (await p.locator('.viewer .va').innerText()).replace(/\s+/g, ' ').trim() === 'Change photo Remove photo');
    check('Back closes the photo first', (await back()).startsWith('#/session') && await p.locator('.viewer').count() === 0);
    check('Back after Finish goes Home (not to the finished session)', await back() === '#/');
    // A day with missed targets gets "Done. Every session counts." — it must look right too.
    await p.click('button[data-act=newPlan]');
    await p.click('text=+ Add exercise'); await p.locator('.pick', { hasText: 'Bench Press (Dumbbell)' }).first().click(); await p.click('button[data-act=closePicker]');
    await p.click('.chip[data-name=location][data-val=Gym]'); await p.click('button:has-text("Start")');
    await p.locator('.ex').nth(0).locator('.setrow').nth(0).locator('input').nth(1).fill('1');
    await p.locator('.ex').nth(0).locator('button.done').nth(0).click();
    await p.click('button:has-text("Finish")'); await p.waitForSelector('.musclemap');
    check('missed targets → "Done. Every session counts."', (await p.locator('.ack .big').innerText()) === 'Done. Every session counts.');
    const ackDone = await ackLooksRight();
    check('"Done" line is not squeezed into a grey box', ackDone === 'ok', ackDone);
    await back();

    section('Exercise history and Progress');
    await tab('History');
    check('History marks the session with a photo by a small camera icon only', await p.locator(`.list a.row[href="#/session/${finishedId}"] .cammark`).count() === 1 && await p.locator('.list img').count() === 0);
    await p.locator('.list a.row[href^="#/session"]', { hasText: 'Concentration Curl' }).first().click();
    check('old session from History has no "after Finish" line', await p.locator('.ack').count() === 0);
    await p.locator('.exname', { hasText: 'Bench Press' }).first().click();
    check('exercise panel opens on Records', (await p.locator('.seg button.on').innerText()) === 'Records' && await p.locator('table.rec').count() === 1);
    const benchHead = await p.locator('table.rec th').allInnerTexts();
    check('two-handed lift: one Best column', benchHead.map(t => t.toUpperCase()).join('|') === 'REPS|BEST', benchHead.join('|'));
    const readCol = async (i) => (await p.locator(`table.rec tbody tr td:nth-child(${i + 2})`).allInnerTexts()).map(t => parseFloat(t));
    const benchBest = await readCol(0);
    check('records never get heavier as reps go up', benchBest.length > 0 && benchBest.every((v, i) => i === 0 || v <= benchBest[i - 1]), benchBest.join(','));
    await p.click('.seg button:has-text("History")');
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
    await p.click('text=+ Add exercise'); await p.fill('#pickq', 'bencg press');
    check('picker shows "Did you mean" for a typo', await p.locator('h3.dym').count() === 1 && /Bench Press \(Dumbbell\)/.test(await p.locator('h3.dym ~ .pick').first().innerText()) && /separate history/.test(await p.locator('.sheetbody').innerText()));
    await p.fill('#pickq', 'romanian');
    const pickLabels = await p.locator('.pick span:last-child').allInnerTexts();
    check('picker labels are never a list number', pickLabels.length >= 2 && !pickLabels.some(t => /^\d+$/.test(t.trim())), pickLabels.join(','));
    await p.fill('#pickq', 'crunch');
    await p.locator('.pick', { hasText: /^Crunch/ }).first().click();
    await p.click('button[data-act=closePicker]');
    await p.locator('.exname', { hasText: 'Crunch' }).first().click();
    check('reps-only exercise shows its most reps', /Most reps in one set/.test(await p.locator('.sheetbody').innerText()) && /\d+ reps/.test(await p.locator('table.rec').innerText()));
    await back(); await back();
    await tab('Progress');
    check('Progress tabs are Lifting | Running | Overview', (await p.locator('.tabs button').allInnerTexts()).join('|') === 'Lifting|Running|Overview');
    check('Exercise progress comes before Weekly overview', /Exercise progress[\s\S]*Weekly overview/i.test((await p.locator('h2.sect').allInnerTexts()).join(' ')));
    await p.click('.selectbtn'); await p.fill('#pickq', 'goblet');
    const found = await p.locator('.pick span:first-child').allInnerTexts();
    check('exercise search filters the A–Z list', found.length === 1 && found[0] === 'Goblet Squat', found.join(','));
    await p.locator('.pick').first().click();
    check('chosen exercise shown', (await p.locator('.selectbtn').innerText()).includes('Goblet Squat'));
    check('Progress opens on Weight, then Est. 1RM', (await p.locator('.chips.center .chip').allInnerTexts()).join('|') === 'Weight|Est. 1RM' && (await p.locator('.chips.center .chip.on').innerText()) === 'Weight');
    check('best box says "heaviest" in kg', /heaviest/.test(await p.locator('.stats').innerText()) && /kg/.test(await p.locator('.stats div').first().innerText()));
    const yTicks = sel => p.locator(sel).evaluateAll(svgs => svgs.flatMap(s => [...s.querySelectorAll('text.ax[x="30"]')].map(t => t.textContent)));
    const liftTicks = await yTicks('.chartbox svg.chart');
    check('Progress Lifting: Y axis shows whole numbers only', liftTicks.length > 0 && liftTicks.every(t => /^-?\d+$/.test(t)), liftTicks.join(','));
    const progRows = await p.locator(".recent a.rs").allInnerTexts();
    check('Recent sessions: up to 5 rows with weight × reps', progRows.length > 0 && progRows.length <= 5 && progRows.every(t => /kg × \d/.test(t)), progRows[0]);
    const chartBox = await p.locator('.chartbox svg.chart').first().boundingBox();
    await p.mouse.click(chartBox.x + chartBox.width - 12, chartBox.y + chartBox.height / 2);
    check('tapping the chart shows the actual weight', /kg × \d/.test(await p.locator('.chartbox .tip').innerText().catch(() => '')));
    await p.click('h2.sect');
    check('tapping elsewhere hides it', await p.locator('.chartbox .tip').count() === 0);
    await p.click('.chip:has-text("Est. 1RM")');
    const rmTicks = await yTicks('.chartbox svg.chart');
    check('Est. 1RM: Y axis shows whole numbers only', rmTicks.length > 0 && rmTicks.every(t => /^-?\d+$/.test(t)), rmTicks.join(','));
    check('Est. 1RM still available', /est\. 1RM/.test(await p.locator('svg.chart').first().innerHTML()) && /best/.test(await p.locator('.stats').innerText()));
    await p.click('.chip:has-text("Weight")');
    await p.click('.tabs button:has-text("Running")');
    check('pace chart marked "faster ↑"', await p.locator('text=faster ↑').count() === 1);
    const kmTicks = await yTicks('section.card:has(h3:text("Running km per week")) svg');
    check('km per week: whole numbers', kmTicks.length > 0 && kmTicks.every(t => /^\d+$/.test(t)), kmTicks.join(','));
    const paceTicks = await yTicks('section.card:has(h3:text("Pace")) svg');
    check('pace axis on round times (whole 5/10/15/30 s steps)', paceTicks.length > 0 && paceTicks.every(t => /:[0-5][05]$/.test(t)), paceTicks.join(','));
    const runFills = await p.locator('section.card:has(h3:text("Running km per week")) rect').evaluateAll(rs => [...new Set(rs.map(r => r.getAttribute('fill')))]);
    check('km per week bars are running blue', runFills.join() === 'var(--run)', runFills.join());
    check('Running tab label is blue', await p.evaluate(() => getComputedStyle(document.querySelector('.tabs button.on')).color) === 'rgb(110, 168, 254)');
    check('pace filter: Outdoor | Treadmill | All, Outdoor first', (await p.locator('.chips.center .chip').allInnerTexts()).join('|') === 'Outdoor|Treadmill|All' && (await p.locator('.chips.center .chip.on').innerText()) === 'Outdoor');
    const paceFills = await p.locator('section.card:has(h3:text("Pace")) circle').evaluateAll(cs => [...new Set(cs.map(c => c.getAttribute('fill') === 'var(--surface)' ? c.getAttribute('stroke') : c.getAttribute('fill')))]);
    check('pace points are running blue (no location colours)', paceFills.join() === 'var(--run)', paceFills.join());
    const outdoorCount = await p.locator('section.card:has(h3:text("Pace")) circle').count();
    await p.click('.chip[data-name=paceView][data-val=all]');
    check('All shows every run', await p.locator('section.card:has(h3:text("Pace")) circle').count() >= outdoorCount && outdoorCount > 0);
    await p.click('.chip[data-name=paceView][data-val=outdoor]');
    const pts = await p.locator('section.card:has(h3:text("Pace")) circle').evaluateAll(cs => cs.map(c => ({ y: +c.getAttribute('cy'), t: c.textContent })));
    const pace = t => { const m = /(\d+):(\d+)\/km/.exec(t); return m ? +m[1] * 60 + +m[2] : 0; };
    const fastest = [...pts].sort((a, b) => pace(a.t) - pace(b.t))[0], highest = [...pts].sort((a, b) => a.y - b.y)[0];
    check('fastest run is plotted highest', fastest && highest && fastest.t === highest.t, `${fastest?.t} vs ${highest?.t}`);

    section('New exercises');
    await tab('Home'); await p.click('button[data-act=newPlan]');
    await p.click('text=+ Add exercise'); await p.fill('#pickq', 'seated cable');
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
    await p.reload(); await p.waitForSelector('.hero');
    const lib = await p.evaluate(() => new Promise(res => { const r = indexedDB.open('lift-run-journey'); r.onsuccess = () => { r.result.transaction('exercises').objectStore('exercises').getAll().onsuccess = ev => res(ev.target.result); }; }));
    const rows = lib.filter(e => /row cable|seated cable row/i.test(e.name));
    check('"row cable" becomes Seated Cable Row (one exercise, cable, 5 kg steps)', rows.length === 1 && rows[0].id === 'own-row' && rows[0].name === 'Seated Cable Row' && rows[0].equipment === 'cable' && rows[0].step === 5, JSON.stringify(rows.map(e => [e.id, e.name, e.equipment, e.step])));
    await tab('History'); await p.locator('.list a.row[href="#/session/own-row-s"]').click();
    await p.click('button.chip:has-text("Back")');
    check('its logged sets now count as lats in the muscle map', /Lats/.test(await p.locator('.musclemap').textContent()) && await p.evaluate(() => [...document.querySelectorAll('.musclemap path')].some(x => !['#262b33', '#1c2027'].includes(x.getAttribute('fill')))));
    await back();

    section('Design v4.0: location colours only in charts');
    await tab('History');
    const colourInLists = await p.evaluate(() => [...document.querySelectorAll('.list *, .recent-home *')].filter(e => /--(home|gym|off)\b|#a48fd0|#d4a35e|#d97c64/i.test(e.getAttribute('style') || '')).length);
    check('History rows: location is grey text, no coloured dots', colourInLists === 0 && await p.locator('.monthh').count() > 0 && await p.evaluate(() => { const b = document.querySelector('.list .badge'); return !b || getComputedStyle(b).color === getComputedStyle(document.documentElement).getPropertyValue('--muted').trim().replace(/^#9aa3ab$/i, 'rgb(154, 163, 171)'); }));
    await tab('Home');
    check('Home Recent: no coloured location dots', await p.evaluate(() => [...document.querySelectorAll('.recent-home *')].every(e => !/--(home|gym|off)\b/.test(e.getAttribute('style') || ''))));

    section('Run, body weight, navigation');
    await tab('Home'); await p.click('button[data-h="#/run/new"]');
    const saveOff = await p.evaluate(() => { const b = document.querySelector('[data-act=saveRun]'); return { dis: b.disabled, t: b.textContent.trim(), idle: document.querySelector('#rhero').classList.contains('idle') }; });
    check('Log run: Save waits for distance and time ("Add distance and time")', saveOff.dis && saveOff.t === 'Add distance and time' && saveOff.idle, JSON.stringify(saveOff));
    await p.fill('[data-run=distKm]', '4');
    check('Log run: distance alone keeps Save off', await p.evaluate(() => document.querySelector('[data-act=saveRun]').disabled) && (await p.locator('#rdist').innerText()) === '4.00');
    await p.fill('[data-run=durSec]', '3000');
    check('Log run: the hero fills in live (no re-render: the field keeps focus)', (await p.locator('#rtime').innerText()) === '30:00' && await p.evaluate(() => document.activeElement && document.activeElement.dataset.run === 'durSec' && !document.querySelector('[data-act=saveRun]').disabled));
    const dtw = await p.evaluate(() => { const d = document.querySelector('[data-run=date]').getBoundingClientRect().width, g = document.querySelector('[data-run=distKm]').closest('.grid2').getBoundingClientRect().width; return d / g; });
    check('Log run: Date & time has the full width, so the time is not cut off', dtw >= 0.9, dtw.toFixed(2));
    check('fields you type in stay selectable', await p.evaluate(() => getComputedStyle(document.querySelector('[data-run=distKm]')).userSelect) === 'text');
    check('"3000" on the number pad → pace 7:30 /km', (await p.locator('#pace').innerText()) === '7:30');
    check('Log a run uses running blue', await p.evaluate(() => getComputedStyle(document.querySelector('button[data-act=saveRun]')).backgroundColor) === 'rgb(110, 168, 254)');
    await p.click('button:has-text("Save")');
    const runLine = await p.locator('.ack .big').innerText().catch(() => '');
    check('saved run → summary with a positive line', (await where()).startsWith('#/rundone/') && ['Your longest run yet.', 'Your fastest pace yet.', 'Your longest run this month.', 'Every step matters.'].includes(runLine), runLine);
    check('run summary: distance as the big number, then time and pace, in blue', /^4\.00\s*km$/.test((await p.locator('.runhero .km').innerText()).trim()) && /30:00[\s\S]*7:30/.test(await p.locator('.stats').innerText()) && await p.evaluate(() => getComputedStyle(document.querySelector('[data-act=runDone]')).backgroundColor) === 'rgb(110, 168, 254)', await p.locator('.runhero .km').innerText());
    check('run summary shows this week by day and the month', await p.locator('.daybars .db').count() === 7 && /this week/.test(await p.locator('.weekrun').innerText()) && /\d+(\.\d)? km/.test(await p.locator('.weekrun .mon').innerText()));
    await p.setInputFiles('input[data-photo-for]', await testPhoto()); await p.waitForSelector('.moment img');
    await p.click('.momentimg'); await p.click('.viewer [data-act=removePhoto]'); await p.waitForTimeout(200);
    check('Remove photo (after confirm) brings back the small "Add photo"', await p.locator('.moment').count() === 0 && await p.locator('.momentbtn').count() === 1);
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
    check('Home stays clean: no race countdown even with a race planned', await p.locator('.card.race').count() === 0 && !/days to/.test(await p.locator('main').innerText()));
    await tab('More'); await p.click('a[href="#/body"]');
    await p.fill('#bwKg', '72'); await p.click('button:has-text("+ Add weight")'); await p.waitForTimeout(200);
    const bwTicks = await yTicks('svg.chart');
    check('body weight: whole numbers on the axis', bwTicks.length > 0 && bwTicks.every(t => /^\d+$/.test(t)), bwTicks.join(','));
    check('body weight page has a chart and the entry', await p.locator('.chart').count() === 1 && (await p.locator('main').innerText()).includes('72 kg'));
    check('Back: Body weight → More → Home', await back() === '#/more' && await back() === '#/');
    await p.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await p.waitForTimeout(100);
    await tab('Progress'); await tab('Home');
    check('Home opens at the top after switching tabs', await p.evaluate(() => window.scrollY) === 0);
    await tab('History');
    const row = p.locator('.list a.row[href^="#/session"]').nth(8);
    await row.scrollIntoViewIfNeeded(); await p.evaluate(() => window.scrollBy(0, 200)); await p.waitForTimeout(100);
    const y0 = await p.evaluate(() => window.scrollY);
    await row.click({ force: true }); await back(); await p.waitForTimeout(150);
    check('Back to History keeps the scroll position', Math.abs(await p.evaluate(() => window.scrollY) - y0) < 5, `${y0} vs ${await p.evaluate(() => window.scrollY)}`);
    await tab('Home');
    check('Back on Home leaves the app', await back() === 'LEFT APP');
    await p.goForward(); await p.waitForSelector('.hero');

    section('Bike and swim (log only)');
    {
      await tab('Home');
      const kmBefore = await p.locator('.wk .km b').innerText();
      await p.click('button[data-h="#/run/new"]');
      check('Log: Run · Bike · Swim on a new entry, Run chosen', (await p.locator('.sportseg button').allInnerTexts()).join() === 'Run,Bike,Swim' && (await p.locator('.sportseg button.on').innerText()) === 'Run');
      await p.click('.sportseg button[data-val=bike]');
      const b0 = await p.evaluate(() => { const b = document.querySelector('[data-act=saveRun]'); return { h: document.querySelector('header.top h1').textContent, dis: b.disabled, t: b.textContent.trim(), on: document.querySelector('.chip.on[data-name=rset]')?.textContent, form: document.querySelector('section.card.form').innerText }; });
      check('Bike: "Log bike ride", Indoor chosen, Save waits for the time ("Add time")', b0.h === 'Log bike ride' && b0.dis && b0.t === 'Add time' && b0.on === 'Indoor', JSON.stringify(b0).slice(0, 200));
      check('Bike: no type, race or sleep question', !/Type|Sleep last night|Race name/.test(b0.form));
      // A day of this week other than today, so the week strip shows the bike day.
      const dayIso = await p.evaluate(() => { const t = new Date(), mon = new Date(t); mon.setDate(t.getDate() - ((t.getDay() + 6) % 7)); const d = t.getDay() === 1 ? new Date(t.getTime() + 6 * 864e5) : mon; const pad = v => String(v).padStart(2, '0'); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; });
      await p.fill('[data-run=date]', `${dayIso}T07:00`);
      await p.fill('[data-run=durSec]', '11500');
      check('Bike: time alone switches Save on', await p.evaluate(() => !document.querySelector('[data-act=saveRun]').disabled) && (await p.locator('#rtime').innerText()) === '1:15:00');
      await p.fill('[data-run=dist]', '32');
      check('Bike: the card shows 32.00 km, 25.6 km/h and 1:15:00 while typing', (await p.locator('#rdist').innerText()) === '32.00' && (await p.locator('#pace').innerText()) === '25.6' && /avg km\/h/.test(await p.locator('#rhero').innerText()));
      check('Bike form fits the phone width', await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await p.click('button[data-act=chip][data-name=rloc][data-val=Gym]');
      await p.click('button[data-act=saveRun]');
      check('Bike saved → Home with "Bike ride saved"', (await where()) === '#/' && (await p.locator('.toast').allInnerTexts()).some(t => t.includes('Bike ride saved')));
      check('Home: running km unchanged by the bike ride', (await p.locator('.wk .km b').innerText()) === kmBefore, `${kmBefore} → ${await p.locator('.wk .km b').innerText()}`);
      const strip = await p.evaluate(iso => { const mon = new Date(); mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7)); const i = Math.round((new Date(iso + 'T12:00') - new Date(mon.getFullYear(), mon.getMonth(), mon.getDate(), 12)) / 864e5); return document.querySelectorAll('.wkdays > div')[i]?.querySelector('i').className; }, dayIso);
      check('Home: the bike day is blue on the week strip; the key says "cardio"', /^(r|lr)$/.test(strip) && /cardio/.test(await p.locator('.wk .key').innerText()), strip);
      check('Home: no bike or swim count in This week', !/bike|swim/i.test(await p.locator('.wkcard').innerText()));
      const recent = await p.locator('.recent-home').innerText();
      check('Home Recent: "Indoor bike" with 32 km · 1:15:00 · 25.6 km/h', /Indoor bike\s+32 km · 1:15:00 · 25\.6 km\/h/.test(recent), recent.replace(/\n/g, ' / '));
      await p.click('button[data-h="#/run/new"]');
      check('the next new entry starts again at Run', (await p.locator('.sportseg button.on').innerText()) === 'Run' && (await p.locator('header.top h1').innerText()) === 'Log run');
      await p.click('.sportseg button[data-val=swim]');
      check('Swim: "Log swim", Pool chosen, distance in metres', (await p.locator('header.top h1').innerText()) === 'Log swim' && (await p.locator('.chip.on[data-name=rset]').innerText()) === 'Pool' && /Distance \(m\)/.test(await p.locator('section.card.form').innerText()));
      await p.fill('[data-run=dist]', '1000'); await p.fill('[data-run=durSec]', '2800');
      check('Swim: the card shows 1,000 m and 2:48 /100 m', (await p.locator('#rdist').innerText()) === '1,000' && (await p.locator('#pace').innerText()) === '2:48' && /pace \/100 m/.test(await p.locator('#rhero').innerText()));
      await p.click('button[data-act=saveRun]');
      check('Swim saved → Home with "Swim saved"', (await where()) === '#/' && (await p.locator('.toast').allInnerTexts()).some(t => t.includes('Swim saved')));
      await tab('History');
      const hist = await p.locator('main').innerText();
      check('History: Pool swim (1,000 m, 2:48 /100 m) and Indoor bike (32 km, 25.6 km/h) rows', /Pool swim[\s\S]*1,000 m\s+2:48 \/100 m/.test(hist) && /Indoor bike[\s\S]*32 km\s+25\.6 km\/h/.test(hist), hist.slice(0, 300).replace(/\n/g, ' / '));
      await p.click('.seg button[data-val=run]');
      const cardio = await p.locator('.histlist a.row').evaluateAll(rs => rs.map(r => r.getAttribute('href')));
      check('History: the "Cardio" filter shows runs, bike and swim, no sessions', (await p.locator('.seg button.on').innerText()) === 'Cardio' && cardio.length > 2 && cardio.every(h => h.startsWith('#/run/')) && /Indoor bike/.test(await p.locator('main').innerText()));
      await p.click('.histlist a.row:has-text("Pool swim")');
      check('edit a swim: title "Swim", no Run · Bike · Swim switch', (await p.locator('header.top h1').innerText()) === 'Swim' && await p.locator('.sportseg').count() === 0);
      await p.fill('[data-run=dist]', '1500'); await p.click('button[data-act=saveRun]');
      check('edited swim → back to History with 1,500 m', (await where()) === '#/history' && /Pool swim[\s\S]*1,500 m/.test(await p.locator('main').innerText()));
      await p.click('.histlist a.row:has-text("Indoor bike")');
      await p.click('button[data-act=delAct]'); await p.waitForTimeout(300);
      check('delete a bike ride (after confirm) → gone from History', (await where()) === '#/history' && !/Indoor bike/.test(await p.locator('main').innerText()));
      await tab('Progress'); await p.click('.tabs button:has-text("Overview")'); await p.waitForSelector('.ov-run');
      const ov = await p.locator('.ov-act').innerText().catch(() => '');
      check('Overview: a "Bike and swim" card next to Running', /Bike and swim[\s\S]*0\s+bike rides[\s\S]*1\s+swim\b[\s\S]*\d+m\s+time/.test(ov), ov.replace(/\n/g, ' / '));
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
    check('More shows "Includes 1 photo" under Share backup', /Includes 1 photo · (\d+ KB|\d+\.\d MB)/.test(await p.locator('main').innerText()));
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
    await p.reload(); await p.waitForSelector('.hero', { timeout: 5000 }).catch(() => {});
    check('app opens offline', await p.locator('.hero').count() === 1);
    await ctx.setOffline(false);
    await tab('More');
    const ver = ((await p.locator('main').innerText()).match(/v\d+(?:\.\d+)+/) || [''])[0];
    const swv = /VERSION = 'lrj-([\d.]+)'/.exec(fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8'))?.[1];
    check(`version shown (${ver}) matches sw.js (${swv})`, ver === `v${swv}`);
    const swSrc = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    const swFiles = [...swSrc.slice(swSrc.indexOf('const FILES'), swSrc.indexOf('];')).matchAll(/'([^']+)'/g)].map(m => m[1]).filter(f => f !== './');
    check('offline cache lists the fonts and the logo, and every listed file exists', ['fonts/inter-tight.woff2', 'fonts/inter-tight-italic.woff2', 'icons/logo.png'].every(f => swFiles.includes(f)) && swFiles.every(f => fs.existsSync(path.join(ROOT, f))), swFiles.filter(f => !fs.existsSync(path.join(ROOT, f))).join(', '));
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
      await q.goto(URL); await q.waitForSelector('.hero');
      const after = await q.evaluate(() => new Promise(res => { const r = indexedDB.open('lift-run-journey'); r.onsuccess = () => { const d = r.result; d.transaction('sessions').objectStore('sessions').get('old-s').onsuccess = ev => res({ v: d.version, old: !!ev.target.result, photos: d.objectStoreNames.contains('photos'), acts: d.objectStoreNames.contains('activities') }); }; }));
      check('old data survives the update; the photos and activities (bike/swim) stores are added', after.v === 3 && after.old && after.photos && after.acts, JSON.stringify(after));
      await c.close();
    }

    section('Training program');
    {
      const c = await browser.newContext({ viewport: { width: 400, height: 860 } });
      const q = await c.newPage();
      q.on('pageerror', e => errors.push(e.message));
      q.on('dialog', d => d.accept());
      await q.goto(URL); await q.waitForSelector('.hero');
      check('Home without a program: "Start a session"', (await q.locator('[data-act=newPlan] .s').innerText()) === 'Start a session');
      await q.click('button[data-act=newPlan]');
      check('Plan offers a program (optional)', await q.locator('.offer', { hasText: 'Want a training program?' }).count() === 1);
      // An exercise whose range the user changed (Face Pull 10–15) keeps it; small isolation on the default 8–12 gets 12–20.
      // set: [name, lo, hi] changes one exercise's range; without it, returns every exercise (name, range).
      const idbEx = set => q.evaluate(set => new Promise(res => { const r = indexedDB.open('lift-run-journey'); r.onsuccess = () => { const st = r.result.transaction('exercises', 'readwrite').objectStore('exercises'); st.getAll().onsuccess = ev => { const all = ev.target.result; if (set) { const e = all.find(x => x.name === set[0]); e.repMin = set[1]; e.repMax = set[2]; st.put(e).onsuccess = () => res(); } else res(all.map(x => `${x.name} ${x.repMin}-${x.repMax}`).join(', ')); }; }; }), set);
      await idbEx(['Face Pull (Cable)', 10, 15]);
      await q.goto(URL + '#/program'); await q.reload(); await q.waitForSelector('.pq');
      const pf = (k, v) => q.click(`button[data-act=pf][data-k="${k}"][data-v="${v}"]`);
      await pf('prio', 'Back'); await pf('prio', 'Shoulders'); await pf('prio', 'Glutes');
      check('at most 2 priority muscles', await q.locator('button[data-k=prio].on').count() === 2);
      for (const e of ['machine', 'cable', 'smith', 'bar']) await pf('equip', e);
      await q.click('button[data-act=pfMachines]');
      check('"Which machines?" lists the machines (Multi press included), all ticked', await q.locator('.mlist .row').count() === PG.MACHINES.length && PG.MACHINES.length === 11 && await q.locator('.mlist .ck.off').count() === 0);
      await q.click('button[data-act=pfMachines]:has-text("Done")');
      await q.click('button[data-act=createProgram]'); await q.waitForSelector('.exl');
      const names = await q.locator('.exl .nm').allInnerTexts();
      check('program page: Program #1 with 7 exercises, 2 sets, reps from the exercise (8–12)', names.length === 7 && (await q.locator('.exl .right').first().innerText()).replace(/\s+/g, ' ') === '2 sets 8–12 reps', names.join(', '));
      check('program page: priority chips, no set totals', (await q.locator('.prio b').allInnerTexts()).join() === 'Back,Shoulders' && await q.locator('.vol').count() === 0);
      check('program page fits the phone width', await q.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await q.click('button[data-act=progDay][data-i="1"]');
      check('tabs read "Program #1–#3" (no "Day"); #2 shows Back & Hamstrings', (await q.locator('.seg button').allInnerTexts()).map(x => x.trim()).join('|') === 'Program #1|Program #2|Program #3' && (await q.locator('.dayhead h2').innerText()) === 'Back & Hamstrings' && /^Program #2 · /.test(await q.locator('.dayhead p').innerText()), (await q.locator('.seg button').allInnerTexts()).join('|'));
      const stored = await q.evaluate(() => new Promise(res => { const r = indexedDB.open('lift-run-journey'); r.onsuccess = () => { r.result.transaction('meta').objectStore('meta').get('program').onsuccess = ev => res(ev.target.result?.value); }; }));
      check('program saved in meta (part of every backup)', stored && stored.sets === 2 && stored.perSession === 7 && stored.answers.prio.join() === 'Back,Shoulders');
      const allRows = async () => { const out = []; for (let i = 0; i < 3; i++) { await q.click(`button[data-act=progDay][data-i="${i}"]`); out.push(...(await q.locator('.exl .row').allInnerTexts()).map(t => t.replace(/\s+/g, ' '))); } return out; };
      let rows = await allRows();
      check('small isolation exercises aim for 12–20 reps (lateral raise)', rows.some(t => /^\d+ Lateral Raise .* 12–20 reps$/.test(t)), rows.filter(t => /Lateral/.test(t)).join(' | '));
      check('a range you changed is kept (Face Pull 10–15)', rows.some(t => /Face Pull \(Cable\).* 10–15 reps$/.test(t)), rows.filter(t => /Face Pull/.test(t)).join(' | '));
      check('compound lifts keep their own range (8–12)', rows.some(t => /Lat Pulldown \(Cable\).* 8–12 reps$/.test(t)));
      const rdl = 'Romanian Deadlift (Dumbbell)';
      check('the program has Romanian Deadlift before replacing it', rows.some(t => t.includes(rdl)));
      await q.evaluate(() => { window.__dialogs = []; });
      await q.click(`.exl .row[data-n="${rdl}"]`).catch(async () => { await q.click('button[data-act=progDay][data-i="1"]'); await q.click(`.exl .row[data-n="${rdl}"]`); });
      await q.waitForTimeout(400);
      rows = await allRows();
      check('tap an exercise → "Replace …?" → it is gone and another hamstring exercise takes its place', (await q.evaluate(() => window.__dialogs.join(' '))).includes(`Replace ${rdl}?`) && !rows.some(t => t.includes(rdl)) && rows.some(t => / Hamstrings /.test(t)), rows.filter(t => /Hamstrings/.test(t)).join(' | '));
      await q.click('button[data-act=progEdit]');
      check('Change answers lists it under "Not in your program"', await q.locator(`button[data-act=pfUnavoid][data-v="${rdl}"]`).count() === 1);
      await q.click(`button[data-act=pfUnavoid][data-v="${rdl}"]`);
      await q.click('button[data-act=createProgram]'); await q.waitForSelector('.exl');
      check('× brings it back', (await allRows()).some(t => t.includes(rdl)));
      // The list is locked for the cycle: a different list stored for this cycle stays (as after a rule update).
      const metaProg = fn => q.evaluate(fn => new Promise(res => { const r = indexedDB.open('lift-run-journey'); r.onsuccess = () => { const st = r.result.transaction('meta', 'readwrite').objectStore('meta'); st.get('program').onsuccess = ev => { const v = ev.target.result.value; const d = new Date(); if (fn.weeksBack != null) { d.setDate(d.getDate() - 7 * fn.weeksBack); v.created = d.toISOString().slice(0, 10); } if (fn.first) v.lock.g.sessions[0].items[0].n = fn.first; if (fn.unlock) delete v.lock; st.put({ id: 'program', value: v }).onsuccess = () => res(v.lock?.cycle); }; }; }), fn);
      const lockedCycle = await metaProg({ first: 'Push Up' });
      await q.reload(); await q.waitForSelector('.exl'); await q.click('button[data-act=progDay][data-i="0"]');
      check('the list is locked: the stored cycle list is shown, not rebuilt', lockedCycle === 0 && (await q.locator('.exl .nm').first().innerText()) === 'Push Up', await q.locator('.exl .nm').first().innerText());
      check('header shows the week of 6, no cycle number', /week 1 of 6/.test(await q.locator('.card .muted.small').first().innerText()) && !/cycle/i.test(await q.locator('.card .muted.small').first().innerText()), await q.locator('.card .muted.small').first().innerText());
      await metaProg({ weeksBack: 3 }); await q.reload(); await q.waitForSelector('.exl'); await q.click('button[data-act=progDay][data-i="0"]');
      check('week 4 of the same cycle: same list (no weekly rotation)', (await q.locator('.exl .nm').first().innerText()) === 'Push Up' && /week 4 of 6/.test(await q.locator('.card .muted.small').first().innerText()));
      await metaProg({ weeksBack: 6 }); await q.goto(URL); await q.waitForSelector('.hero');
      await q.goto(URL + '#/program'); await q.waitForSelector('.exl'); await q.click('button[data-act=progDay][data-i="0"]');
      const after6 = await metaProg({});
      check('after the deload week a new cycle builds a fresh list and locks it', after6 === 1 && (await q.locator('.exl .nm').first().innerText()) !== 'Push Up' && /· week 1 of 6/.test(await q.locator('.card .muted.small').first().innerText()), `${after6} ${await q.locator('.exl .nm').first().innerText()}`);
      await metaProg({ weeksBack: 0, unlock: true }); await q.reload(); await q.waitForSelector('.exl');
      await q.click('button[data-act=progDay][data-i="0"]');
      await q.goto(URL); await q.waitForSelector('.hero');
      check('Home shows nothing of the program ("Start a session")', (await q.locator('[data-act=newPlan] .s').innerText()) === 'Start a session');
      await q.click('button[data-act=newPlan]');
      check('Plan is filled with today\'s 7 exercises', (await q.locator('.progline b').innerText()) === 'Program #1 · Back & Quads' && await q.locator('.card.ex').count() === 7);
      await q.click('[data-act=openDaySheet]');
      await q.click('button.pick[data-act=pickDay][data-i="free"]');
      check('Free session: empty plan, the program waits', (await q.locator('.progline b').innerText()) === 'Free session' && await q.locator('.card.ex').count() === 0);
      await q.click('[data-act=openDaySheet]'); await q.click('button.pick[data-act=pickDay][data-i="0"]');
      check('pick Program #1 again', await q.locator('.card.ex').count() === 7);
      // v4.5: "Free session instead" right on Plan, and back again.
      await q.click('.freelink button');
      check('Plan: "Free session instead" empties the list; the program waits', (await q.locator('.progline b').innerText()) === 'Free session' && await q.locator('.card.ex').count() === 0 && (await q.locator('.freelink').innerText()) === 'Back to Program #1');
      await q.click('.freelink button');
      check('Plan: "Back to Program #1" fills the 7 exercises again', (await q.locator('.progline b').innerText()) === 'Program #1 · Back & Quads' && await q.locator('.card.ex').count() === 7 && (await q.locator('.freelink').innerText()) === 'Free session instead');
      // Log sets on the first k exercises of the session, then Finish.
      const logFirst = async k => { for (let i = 0; i < k; i++) { const ex = q.locator('.ex').nth(i); const ins = ex.locator('.setrow').nth(0).locator('input'); for (let j = 0; j < await ins.count(); j++) await ins.nth(j).fill('10'); await ex.locator('button.done').nth(0).click(); await q.waitForTimeout(150); } };
      const sessProg = () => q.evaluate(() => new Promise(res => { const r = indexedDB.open('lift-run-journey'); r.onsuccess = () => { r.result.transaction('sessions').objectStore('sessions').getAll().onsuccess = ev => res(ev.target.result.filter(s => s.status === 'done').sort((a, b) => (a.end < b.end ? 1 : -1))[0]?.program); }; }));
      // Not the program day: 3 of the 7 exercises done (the day's exercises were mostly removed) → the program waits.
      await q.click('button.rm, button[data-act=rmPlan]'); // one removed on Plan before Start
      await q.click('button.chip:has-text("Gym")'); await q.click('button:has-text("Start")');
      await logFirst(3);
      await q.click('button:has-text("Finish")'); await q.waitForSelector('.ack');
      const sp0 = await sessProg(), t0 = (await q.locator('.toast').allInnerTexts()).join(' | ');
      check('3 of 7 done → not Program #1: saved as a free session, "Program #1 is still next"', sp0 && sp0.free === true && sp0.dayIds.length === 7 && sp0.planned.length === 6 && t0.includes('Session saved · Program #1 is still next'), JSON.stringify(sp0) + ' ' + t0);
      await q.goto(URL + '#/program'); await q.waitForSelector('.exl');
      check('after that session: Program #1 is still next', /^Program #1 · next/.test(await q.locator('.dayhead p').innerText()), await q.locator('.dayhead p').innerText());
      // The program day: 4 of 7 done (half, rounded up) → it counts, 1–3 changed or left out is fine.
      await q.goto(URL); await q.waitForSelector('.hero'); await q.click('button[data-act=newPlan]');
      check('Lift shows Program #1 again', (await q.locator('.progline b').innerText()) === 'Program #1 · Back & Quads' && await q.locator('.card.ex').count() === 7);
      await q.click('button.chip:has-text("Gym")'); await q.click('button:has-text("Start")');
      await logFirst(4);
      await q.click('button:has-text("Finish")'); await q.waitForSelector('.ack');
      const sp = await sessProg();
      check('4 of 7 done → Program #1 done; the session keeps the day and what was planned', sp && sp.day === 0 && !sp.free && sp.planned.length === 7, JSON.stringify(sp));
      await q.goto(URL); await q.waitForSelector('.hero');
      check('after Finish: Home still says only "Start a session"', (await q.locator('[data-act=newPlan] .s').innerText()) === 'Start a session');
      await q.goto(URL + '#/program'); await q.waitForSelector('.exl');
      check('after Finish: Program #2 is next', /^Program #2 · next/.test(await q.locator('.dayhead p').innerText()), await q.locator('.dayhead p').innerText());
      // v4.4: Change answers keeps the timeline, and equipment just added shows up at once.
      const progMeta = () => q.evaluate(() => new Promise(res => { const r = indexedDB.open('lift-run-journey'); r.onsuccess = () => { r.result.transaction('meta').objectStore('meta').get('program').onsuccess = ev => res(ev.target.result.value); }; }));
      await q.evaluate(() => new Promise(res => { const r = indexedDB.open('lift-run-journey'); r.onsuccess = () => { const st = r.result.transaction('meta', 'readwrite').objectStore('meta'); st.get('program').onsuccess = ev => { const v = ev.target.result.value; const d = new Date(); d.setDate(d.getDate() - 14); v.created = d.toISOString().slice(0, 10); st.put({ id: 'program', value: v }).onsuccess = res; }; }; }));
      await q.reload(); await q.waitForSelector('.exl');
      const pm0 = await progMeta();
      check('week 3 of 6 before Change answers', /week 3 of 6/.test(await q.locator('.card .muted.small').first().innerText()));
      await q.click('button[data-act=progEdit]'); await pf('equip', 'barbell');
      await q.click('button[data-act=createProgram]'); await q.waitForSelector('.exl');
      const pm1 = await progMeta(), toastTxt = (await q.locator('.toast').allInnerTexts()).join(' | ');
      const lockNames = pm1.lock.g.sessions.flatMap(x => x.items.map(i => i.n));
      check('Change answers keeps the timeline: same start date, still week 3 of 6, Program #2 still next', pm1.created === pm0.created && pm1.next === pm0.next && /week 3 of 6/.test(await q.locator('.card .muted.small').first().innerText()) && /^Program #2 · next/.test(await q.locator('.dayhead p').innerText()), `${pm0.created}→${pm1.created} ${pm0.next}→${pm1.next}`);
      check('toast: "Program updated · week 3 of 6 continues"', toastTxt.includes('Program updated · week 3 of 6 continues'), toastTxt);
      check('the barbell just added is used at once in this cycle\'s list', lockNames.some(n => /\(Barbell\)/.test(n)) && JSON.stringify(pm1.fresh) === JSON.stringify({ cycle: 0, list: ['barbell'] }), lockNames.join(', '));
      check('the sets per exercise stay as they were', pm1.sets === pm0.sets && pm1.perSession === pm0.perSession);
      await q.goto(URL); await q.waitForSelector('.hero');
      // Deload week: move the start date back 5 weeks.
      await q.evaluate(() => new Promise(res => { const r = indexedDB.open('lift-run-journey'); r.onsuccess = () => { const st = r.result.transaction('meta', 'readwrite').objectStore('meta'); st.get('program').onsuccess = ev => { const v = ev.target.result.value; const d = new Date(); d.setDate(d.getDate() - 36); v.created = d.toISOString().slice(0, 10); st.put({ id: 'program', value: v }).onsuccess = res; }; }; }));
      await q.reload(); await q.waitForSelector('.hero');
      await q.click('button[data-act=newPlan]');
      check('deload week: Plan says so', await q.locator('.deloadnote', { hasText: 'Deload week' }).count() === 1);
      await q.click('button.chip:has-text("Gym")'); await q.click('button:has-text("Start")');
      const setCounts = await q.locator('.ex').evaluateAll(es => es.map(e => e.querySelectorAll('.setrow:not(.drop)').length));
      check('deload: every exercise starts with half the sets (1)', setCounts.length === 7 && setCounts.every(n => n === 1), setCounts.join(','));
      await q.evaluate(() => { window.__dlgManual = true; });
      await q.click('button[data-act=discard]'); await q.waitForSelector('.dlg');
      check('Discard asks in a styled dialog (not the browser pop-up)', /Discard this session\?/.test(await q.locator('.dlg').innerText()) && await q.locator('.dlg [data-ok]').innerText() === 'Discard');
      await q.click('.dlg [data-cancel]'); await q.waitForTimeout(300);
      check('Cancel keeps the session', await q.locator('.dlg').count() === 0 && q.url().includes('#/workout/') && await q.locator('.ex').count() === 7);
      await q.click('button[data-act=discard]'); await q.waitForSelector('.dlg');
      await q.goBack(); await q.waitForTimeout(300);
      check('Back closes the dialog and stays on the session', await q.locator('.dlg').count() === 0 && q.url().includes('#/workout/') && await q.locator('.ex').count() === 7);
      await q.click('button[data-act=discard]'); await q.waitForSelector('.dlg'); await q.keyboard.press('Escape'); await q.waitForTimeout(300);
      check('Escape cancels the dialog too', await q.locator('.dlg').count() === 0 && q.url().includes('#/workout/'));
      await q.evaluate(() => { window.__dlgManual = false; });
      await q.click('button[data-act=discard]').catch(() => {});
      await q.waitForFunction(() => !document.querySelector('.dlg') && !location.hash.startsWith('#/workout')).catch(() => {});
      await q.goto(URL + '#/program'); await q.waitForSelector('.exl');
      await q.click('button[data-act=progStop]'); await q.waitForTimeout(300);
      await q.goto(URL); await q.waitForSelector('.hero');
      check('Stop program: Lift is a free plan again', (await q.locator('[data-act=newPlan] .s').innerText()) === 'Start a session');
      const back = await idbEx();
      check('Stop program: ranges come back (lateral raise 8–12, Face Pull still 10–15)', /Lateral Raise \(Cable\) 8-12/.test(back) && /Lateral Raise \(Dumbbell\) 8-12/.test(back) && /Face Pull \(Cable\) 10-15/.test(back), back);
      await q.click('button[data-act=newPlan]');
      await q.click('button[data-act=hideOffer]');
      await q.goto(URL + '#/plan'); await q.waitForTimeout(200);
      check('"Not now" hides the offer for good', await q.locator('.offer').count() === 0);
      await c.close();
    }

    section('Overview on screen matches the data');
    {
      // A fresh phone with hand-made sessions and runs, dated relative to today; the screen must show the hand-counted numbers.
      const c = await browser.newContext({ viewport: { width: 400, height: 860 } });
      const q = await c.newPage();
      q.on('pageerror', e => errors.push(e.message));
      await q.goto(URL); await q.waitForSelector('.hero');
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
      await q.reload(); await q.waitForSelector('.hero');
      await q.click('.tabbar a:has-text("Progress")'); await q.click('.tabs button:has-text("Overview")'); await q.waitForSelector('.ov-lift');
      const kpis = async sel => q.locator(`${sel} .kpi > div`).evaluateAll(ds => ds.map(x => `${x.querySelector('b').textContent}|${x.querySelector('em')?.textContent ?? ''}`));
      const lift = await kpis('.ov-lift'), run = await kpis('.ov-run');
      check('screen: sessions 3 (+1), working sets 6 (+3), time 1h 45m (−15m)', lift.join(' ; ') === '3|+1 ; 6|+3 ; 1h 45m|−15m', lift.join(' ; '));
      check('screen: runs 3 (+2), 15 km (+10), easy pace 7:48 (32 s faster)', run.join(' ; ') === '3|+2 ; 15|+10 ; 7:48|32 s faster', run.join(' ; '));
      const groups = await q.locator('.ov-groups .mg').evaluateAll(ms => ms.map(m => `${m.dataset.g}=${m.querySelector('b').textContent}`));
      check('screen: muscle groups Legs 4, Chest 4, Core 2 (glute bridge and plank included)', groups.join(',') === 'Legs=4,Back=0,Chest=4,Shoulders=0,Arms=0,Core=2', groups.join(','));
      check('screen: "before" total 3 sets (Chest 2 + Legs 1)', /Before \(3 sets\)/.test(await q.locator('.mgkey').innerText()), await q.locator('.mgkey').innerText());
      const where = await q.locator('.ov-where .tx').allInnerTexts();
      check('screen: where now "Offshore and Home", before "Mostly Home"', where.join('|') === 'Offshore and Home|Mostly Home', where.join('|'));
      const bars = await q.locator('.ov-where .bar').evaluateAll(bs => bs.map(b => [...b.querySelectorAll('i')].map(i => i.title).join(',')));
      check('screen: location bars Home 2 · Gym 1 · Offshore 3 / Home 2 · Gym 1', bars.join(' | ') === 'Home 2,Gym 1,Offshore 3 | Home 2,Gym 1', bars.join(' | '));
      await q.click('.chip[data-name=ovDays][data-val="90"]');
      const lift3 = await kpis('.ov-lift');
      check('3 months: sessions 6, working sets 14', lift3[0].startsWith('6|') && lift3[1].startsWith('14|'), lift3.join(' ; '));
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
await browserTests();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
