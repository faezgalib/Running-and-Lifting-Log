// Progress → Overview: this period vs the one before (30 or 90 days, ending today).
// Pure functions (no DOM) so the release tests can check every number against hand-made data.
import { workingSets } from './recommend.js';
import { musclesOf } from './muscles.js';
import { isoDate, parseLocal } from './util.js';

// Muscle → the group shown in the Overview bars.
const GROUP_OF = {
  quads: 'Legs', glutes: 'Legs', hams: 'Legs', calves: 'Legs', adductors: 'Legs', tibialis: 'Legs',
  lats: 'Back', upperback: 'Back', traps: 'Back', lowback: 'Back',
  chest: 'Chest', fdelt: 'Shoulders', sdelt: 'Shoulders', rdelt: 'Shoulders',
  biceps: 'Arms', triceps: 'Arms', forearms: 'Arms', abs: 'Core', obliques: 'Core',
};
export const GROUPS_SHOWN = ['Legs', 'Back', 'Chest', 'Shoulders', 'Arms', 'Core'];

// Sets that count, the same way as the muscle map: reps, a hold (seconds) or a distance.
export const countedSets = (e, ex) => (ex.format === 'hold' ? (e.sets || []).filter(x => (x.sec || x.secR || x.secL) > 0).length
  : ex.format === 'dist' ? (e.sets || []).filter(x => x.m > 0).length : workingSets(e, ex).length);

// The group an exercise's sets go to: the group of its main muscle (highest share). Each set counts once.
export function groupOf(ex) {
  const m = musclesOf(ex);
  if (!m) return null;
  let best = null;
  for (const [k, w] of Object.entries(m)) if (GROUP_OF[k] && (!best || w > best[1])) best = [k, w];
  return best ? GROUP_OF[best[0]] : null;
}

const day = iso => iso.slice(0, 10);
const shift = (iso, n) => { const d = parseLocal(iso); d.setDate(d.getDate() + n); return isoDate(d); };

// Windows by calendar day, both ends included: [from, to].
export function periods(today, days) {
  const curTo = today, curFrom = shift(today, -(days - 1));
  const prevTo = shift(curFrom, -1), prevFrom = shift(prevTo, -(days - 1));
  return { cur: [curFrom, curTo], prev: [prevFrom, prevTo] };
}

function stats(sessions, runs, exById, [from, to], acts = []) {
  const inWin = d => d >= from && d <= to;
  const ses = sessions.filter(s => s.status === 'done' && inWin(day(s.start)));
  const rns = runs.filter(r => r.distKm > 0 && inWin(day(r.date)));
  let liftSets = 0, timeSec = 0, timed = 0;
  const groups = Object.fromEntries(GROUPS_SHOWN.map(g => [g, 0]));
  for (const s of ses) {
    if (s.end) { const t = (parseLocal(s.end) - parseLocal(s.start)) / 1000; if (t > 0) { timeSec += t; timed++; } }
    for (const e of s.entries) {
      const ex = exById(e.exId);
      if (!ex) continue;
      if (ex.kind === 'lift') liftSets += workingSets(e, ex).length; // same as "working sets" on Home
      const g = groupOf(ex);
      if (g) groups[g] += countedSets(e, ex);
    }
  }
  const km = rns.reduce((a, r) => a + r.distKm, 0);
  const easy = rns.filter(r => r.type === 'Easy' && r.durSec > 0);
  const easyKm = easy.reduce((a, r) => a + r.distKm, 0);
  // Easy pace = total easy time / total easy distance (a long run weighs more than a short one).
  const easyPace = easyKm > 0 ? easy.reduce((a, r) => a + r.durSec, 0) / easyKm : null;
  // Where: every session and run with a location counts once.
  // Bike and swim: counted on their own, never in running km or pace.
  const act = acts.filter(a => inWin(day(a.date)));
  const bikes = act.filter(a => a.sport === 'bike').length, swims = act.filter(a => a.sport === 'swim').length;
  const actSec = act.reduce((a, x) => a + (x.durSec || 0), 0);
  const loc = { Home: 0, Gym: 0, Offshore: 0 };
  for (const x of [...ses, ...rns, ...act]) if (x.location in loc) loc[x.location]++;
  return { sessions: ses.length, liftSets, timeSec: timed ? timeSec : null, runs: rns.length, km, easyPace, groups, loc, bikes, swims, actSec };
}

// Short words for where most training happened.
export function whereLabel(loc) {
  const total = Object.values(loc).reduce((a, b) => a + b, 0);
  if (!total) return 'No training';
  const sorted = Object.entries(loc).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  if (sorted.length === 1) return `All ${sorted[0][0]}`;
  if (sorted[0][1] / total >= 0.6) return `Mostly ${sorted[0][0]}`;
  return `${sorted[0][0]} and ${sorted[1][0]}`;
}

export function overview(sessions, runs, exById, today, days, acts = []) {
  const w = periods(today, days);
  return { windows: w, cur: stats(sessions, runs, exById, w.cur, acts), prev: stats(sessions, runs, exById, w.prev, acts) };
}

// First day on which the period before is fully covered by this person's own training (null = nothing logged yet).
// Until then a comparison would only show that they had not started: the same training every week would look like a big rise.
export function compareFrom(sessions, runs, acts, days) {
  const first = [...sessions.filter(s => s.status === 'done').map(s => s.start), ...runs.filter(r => r.distKm > 0).map(r => r.date), ...acts.map(a => a.date)].sort()[0];
  return first ? shift(day(first), 2 * days - 1) : null;
}

// Day-by-day running totals for a window, so a chart can lay this period over the one before. The last value of each
// list equals the total from stats() for the same window.
export function cumulative(sessions, runs, exById, [from], days) {
  const out = { sets: [], sessions: [], time: [], km: [] }, t = { sets: 0, sessions: 0, time: 0, km: 0 };
  for (let i = 0; i < days; i++) {
    const s = stats(sessions, runs, exById, [shift(from, i), shift(from, i)]);
    t.sets += s.liftSets; t.sessions += s.sessions; t.time += s.timeSec || 0; t.km += s.km;
    for (const k in t) out[k].push(t[k]);
  }
  return out;
}
