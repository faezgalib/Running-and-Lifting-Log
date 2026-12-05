// Four demo exercises (mockup): poses as joint angles, props, cues, and the checks each must pass.
import { side, front, joints, LIMITS, BONE, dist, lerp } from './rig.js';

// Front view, standing or seated. abd = upper arm from straight down, outward; fa = forearm from straight down, outward.
export function frontPose(a, seated) {
  const hipY = seated ? 46 : BONE.shin + BONE.thigh;
  const p = front({ abd: 0, elbow: 0 }, { x: 0, y: hipY - BONE.shin - BONE.thigh });
  const out = { ...p };
  for (const [s, dir] of [['l', -1], ['r', 1]]) {
    const ab = (a.abd * Math.PI) / 180, fa = (a.fa * Math.PI) / 180, sh = out[s + 'sh'];
    out[s + 'el'] = { x: sh.x + dir * BONE.upper * Math.sin(ab), y: sh.y - BONE.upper * Math.cos(ab) };
    out[s + 'wr'] = { x: out[s + 'el'].x + dir * BONE.fore * Math.sin(fa), y: out[s + 'el'].y - BONE.fore * Math.cos(fa) };
  }
  if (seated) { out.lknee = { x: -11, y: hipY }; out.rknee = { x: 11, y: hipY }; out.lfoot = { x: -11, y: 0 }; out.rfoot = { x: 11, y: 0 }; }
  return out;
}
const elbowFront = a => Math.abs(a.fa - a.abd);

export const DEMOS = [
  {
    name: 'Romanian Deadlift (Dumbbell)', view: 'side', root: 'ankle', work: ['thigh'], prop: 'db-hang',
    cues: ['Hips back, back flat', 'Dumbbells close to the legs, soft knees'],
    start: { shin: 0, thigh: 0, torso: 0, arm: 0, fore: 0 },
    end: { shin: 3, thigh: -22, torso: 65, arm: -25, fore: -25 },
    checks: [
      ['knee stays soft: 15–30° at the bottom', a => { const k = joints(a.end).knee; return k >= 15 && k <= 30; }],
      ['torso 45–75° forward at the bottom, back straight', a => a.end.torso >= 45 && a.end.torso <= 75],
      ['dumbbells stay over the foot the whole rep', (a, frames) => frames.every(f => f.p.wrist.x >= -6 && f.p.wrist.x <= BONE.foot + 2)],
      ['dumbbells reach about the knee', a => { const p = side(a.end); return p.wrist.y <= p.knee.y + 18; }],
      ['body balanced over the foot (centre of mass)', (a, frames) => frames.every(f => { const p = f.p; const cx = (0.1 * (p.ankle.x + p.knee.x) / 2 + 0.2 * (p.knee.x + p.hip.x) / 2 + 0.5 * (p.hip.x + p.shoulder.x) / 2 + 0.08 * p.head.x + 0.12 * p.wrist.x); return cx >= -6 && cx <= BONE.foot; })],
      ['arms straight', a => joints(a.start).elbow === 0 && joints(a.end).elbow === 0],
    ],
  },
  {
    name: 'Seated Cable Row', view: 'side', root: 'hip', at: { x: 0, y: 30 }, work: ['upper'], prop: 'cable-row',
    cues: ['Chest up, pull elbows back past the body', 'Torso stays still — no rocking'],
    start: { shin: -80, thigh: -100, torso: 12, arm: 75, fore: 75 },
    end: { shin: -80, thigh: -100, torso: 0, arm: -30, fore: 90 },
    checks: [
      ['torso stays between upright and 15° forward', a => [a.start, a.end].every(p => p.torso >= -5 && p.torso <= 15)],
      ['knees softly bent (10–30°)', a => { const k = joints(a.end).knee; return k >= 10 && k <= 30; }],
      ['elbows end behind the body', a => { const p = side(a.end, 'hip', { x: 0, y: 30 }); return p.elbow.x < p.shoulder.x - 5; }],
      ['hands end at the belly, in front of the body', a => { const p = side(a.end, 'hip', { x: 0, y: 30 }); return p.wrist.x > p.hip.x && p.wrist.y > p.hip.y && p.wrist.y < p.shoulder.y; }],
    ],
  },
  {
    name: 'Lateral Raise (Dumbbell)', view: 'front', work: ['upper'], prop: 'db-front',
    cues: ['Raise to shoulder height, not higher', 'Elbows slightly bent, lead with the elbows'],
    start: { abd: 4, fa: -6 }, end: { abd: 86, fa: 74 },
    checks: [
      ['arms stop at shoulder height (≤ 90°)', a => a.end.abd <= 90],
      ['elbows slightly bent (5–20°) throughout', a => [a.start, a.end].every(p => elbowFront(p) >= 5 && elbowFront(p) <= 20)],
      ['hands no higher than the elbows at the top', a => { const p = frontPose(a.end); return p.rwr.y <= p.rel.y + 0.5; }],
    ],
  },
  {
    name: 'Lat Pulldown (Cable)', view: 'front', seated: true, work: ['upper'], prop: 'pulldown',
    cues: ['Pull the bar to the upper chest', 'Elbows down to the sides; slight lean back'],
    start: { abd: 158, fa: 166 }, end: { abd: 32, fa: 172 },
    checks: [
      ['arms nearly straight at the top (elbow ≤ 10°)', a => elbowFront(a.start) <= 10],
      ['elbow bend within range (≤ 150°)', a => elbowFront(a.end) <= 150],
      ['bar ends between chin and upper chest', a => { const p = frontPose(a.end, true); return p.rwr.y <= p.neck.y + 4 && p.rwr.y >= p.rsh.y - 14; }],
      ['forearms stay near vertical at the bottom (±20°)', a => Math.abs(180 - a.end.fa) <= 20],
    ],
  },
];

// Frames for one rep (down and back), with the posed points.
export function framesOf(d, n = 24) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const k = i / n, a = lerp(d.start, d.end, k);
    out.push({ k, a, p: d.view === 'side' ? side(a, d.root, d.at) : frontPose(a, d.seated) });
  }
  return out;
}

// Checks shared by every demo: bone lengths never change, joints stay in human ranges.
export function check(d) {
  const frames = framesOf(d), res = [];
  if (d.view === 'side') {
    const len = (p, x, y) => dist(p[x], p[y]);
    const ok = frames.every(f => Math.abs(len(f.p, 'ankle', 'knee') - BONE.shin) < 1e-9 && Math.abs(len(f.p, 'knee', 'hip') - BONE.thigh) < 1e-9 && Math.abs(len(f.p, 'hip', 'shoulder') - BONE.torso) < 1e-9 && Math.abs(len(f.p, 'shoulder', 'elbow') - BONE.upper) < 1e-9 && Math.abs(len(f.p, 'elbow', 'wrist') - BONE.fore) < 1e-9);
    res.push(['bone lengths never change', ok]);
    res.push(['joints stay in human ranges (no knee or elbow bending backwards)', frames.every(f => Object.entries(joints(f.a)).every(([j, v]) => v >= LIMITS[j][0] && v <= LIMITS[j][1]))]);
  } else {
    const ok = frames.every(f => ['l', 'r'].every(s => Math.abs(dist(f.p[s + 'sh'], f.p[s + 'el']) - BONE.upper) < 1e-9 && Math.abs(dist(f.p[s + 'el'], f.p[s + 'wr']) - BONE.fore) < 1e-9));
    res.push(['bone lengths never change', ok]);
    res.push(['joints stay in human ranges (shoulder 0–170°, elbow 0–150°)', frames.every(f => f.a.abd >= 0 && f.a.abd <= 170 && elbowFront(f.a) <= 150)]);
    res.push(['left and right move as a mirror', frames.every(f => Math.abs(f.p.lwr.x + f.p.rwr.x) < 1e-9 && Math.abs(f.p.lwr.y - f.p.rwr.y) < 1e-9)]);
  }
  for (const [label, fn] of d.checks) res.push([label, !!fn(d, frames)]);
  return res;
}
