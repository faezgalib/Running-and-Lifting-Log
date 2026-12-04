// Pilot: Bench Press (Dumbbell) and Romanian Deadlift (Dumbbell) with 5 keyframes, real tempo and phase cues.
// Hand positions for the bench are derived from the technique targets (elbow flare, forearm vertical), not guessed.
import { B, v, add, mul, norm, sub, len, angle, build, mix, ease, jointsOf, axes } from './rig.js';

export const BENCH_TOP = 44, BENCH_HALF = 13;
const both = (x, y, z) => ({ l: v(-x, y, z), r: v(x, y, z) });

// Bench: shoulders with the blades set (pulled back 1.5, down 1).
const benchBase = { pelvis: v(0, BENCH_TOP + 9, 0), lean: -90, scap: { ret: 1.5, elev: -1 }, legs: both(26, 0, 36), kneeHint: v(0, 1, 0.2), feet: v(0, 0, 1) };
const sh = build({ ...benchBase, arms: both(30, 90, -40), elbowHint: both(1, 0, 0) }).rsh; // shoulder joint (does not depend on the arms)
const FLARE = 57, ELBOW_DROP = 5; // elbows 57° from the body, 5 below the bench top at the bottom
const dyB = (sh.y - (BENCH_TOP - ELBOW_DROP)) / B.upper, horiz = Math.sqrt(1 - dyB * dyB);
const D = v(horiz * Math.sin((FLARE * Math.PI) / 180), -dyB, horiz * Math.cos((FLARE * Math.PI) / 180));
const elbowB = add(sh, mul(D, B.upper)), wristB = add(elbowB, v(0, B.fore, 0)); // forearm straight up
const topY = sh.y + 0.993 * (B.upper + B.fore); // arms almost straight at the top
const benchK = [
  { ...benchBase, arms: both(sh.x, topY, sh.z), elbowHint: both(1, -0.3, 0.4) },
  { ...benchBase, arms: both((sh.x + wristB.x) / 2 + 1, (topY + wristB.y) / 2, (sh.z + wristB.z) / 2), elbowHint: both(0.9, -0.35, 0.45) },
  { ...benchBase, arms: both(wristB.x, wristB.y, wristB.z), elbowHint: both(D.x, D.y, D.z) },
  { ...benchBase, arms: both((sh.x + wristB.x) / 2 - 1.5, (topY + wristB.y) / 2, (sh.z + wristB.z) / 2), elbowHint: both(0.9, -0.35, 0.45) }, // press slightly in
];

// RDL: feet fixed; bottom from the joint targets (shin 3° forward, thigh 22° back → knee 25°), torso 65°.
const kneeB = v(0, B.shin * Math.cos(0.0524), B.shin * Math.sin(0.0524));
const hipB = add(kneeB, v(0, B.thigh * Math.cos(0.384), -B.thigh * Math.sin(0.384)));
const rdlBase = { legs: both(10, 0, 0), kneeHint: v(0, 0, 1), feet: v(0, 0, 1), scap: { ret: 1.5, elev: 0 } };
const rdlK = [
  { ...rdlBase, pelvis: v(0, B.thigh + B.shin - 0.01, 0), lean: 0, arms: { dir: both(0.03, -1, 0.02) } },
  { ...rdlBase, pelvis: v(0, 85.2, -8), lean: 30, arms: { dir: both(0.05, -1, -0.12) } }, // hips go back first
  { ...rdlBase, pelvis: v(0, hipB.y, hipB.z), lean: 65, arms: { dir: both(0.06, -0.915, -0.403) } },
];

/** Timelines: [from keyframe, to keyframe, seconds, phase cue]. Lowering 2 s, pause, lifting about 1 s. */
export const PILOTS = [
  {
    name: 'Bench Press (Dumbbell)', keys: benchK, muscles: ['chest', 'frontdelt'], props: ['bench', 'db-x'], camRange: { yaw: [95, 150], pitch: [20, 40] },
    timeline: [[0, 0, 0.45, 'Arms almost straight, shoulder blades pulled back'], [0, 2, 2.0, 'Lower slowly — elbows 45–60° from the body'], [2, 2, 0.35, 'Forearms vertical, dumbbells beside the chest'], [2, 0, 1.0, 'Press up and slightly in']],
    via: { '0-2': 1, '2-0': 3 },
    load: f => Math.max(0, Math.min(1, (topY - f.p.rwrist.y) / (topY - wristB.y))),
    arcAt: 'bottom',
  },
  {
    name: 'Romanian Deadlift (Dumbbell)', keys: rdlK, muscles: ['hams', 'glutes'], props: ['db-x'], camRange: { yaw: [70, 130], pitch: [6, 20] },
    timeline: [[0, 0, 0.45, 'Stand tall, shoulders back'], [0, 2, 2.0, 'Push the hips back — back stays flat'], [2, 2, 0.35, 'Hamstrings stretch — dumbbells by the knees'], [2, 0, 1.0, 'Drive the hips forward, squeeze the glutes']],
    via: { '0-2': 1, '2-0': 1 },
    load: f => Math.max(0, Math.min(1, f.pose.lean / 65)),
  },
];

// Pose at time t (seconds, looping): eased across each move, passing through the middle keyframe.
export function sample(d, t) {
  const total = d.timeline.reduce((a, x) => a + x[2], 0);
  let u = ((t % total) + total) % total;
  for (const [a, b, dur, cue] of d.timeline) {
    if (u <= dur || dur === d.timeline.at(-1)[2] && u <= dur + 1e-9) {
      const s = a === b ? 0 : ease(u / dur), mid = d.via[`${a}-${b}`];
      const pose = a === b ? d.keys[a] : mid == null ? mix(d.keys[a], d.keys[b], s) : s < 0.5 ? mix(d.keys[a], d.keys[mid], s * 2) : mix(d.keys[mid], d.keys[b], s * 2 - 1);
      const p = build(pose);
      return { pose, p, cue, phase: a === b ? (a === 0 ? 'top' : 'bottom') : a < b ? 'down' : 'up' };
    }
    u -= dur;
  }
  const p = build(d.keys[0]); return { pose: d.keys[0], p, cue: d.timeline[0][3], phase: 'top' };
}
export const loopSeconds = d => d.timeline.reduce((a, x) => a + x[2], 0);

// ---------- checks on every frame ----------
const BONES = [['lhip', 'lknee', B.thigh], ['lknee', 'lankle', B.shin], ['rhip', 'rknee', B.thigh], ['rknee', 'rankle', B.shin], ['lsh', 'lelbow', B.upper], ['lelbow', 'lwrist', B.fore], ['rsh', 'relbow', B.upper], ['relbow', 'rwrist', B.fore], ['pelvis', 'shoulderC', B.torso]];
export function checks(d, fps = 60) {
  const n = Math.round(loopSeconds(d) * fps), fr = Array.from({ length: n }, (_, i) => sample(d, i / fps)), j = fr.map(f => jointsOf(f.p));
  const res = [
    [`bone lengths never change (${n} frames)`, fr.every(f => BONES.every(([a, b, L]) => Math.abs(len(sub(f.p[a], f.p[b])) - L) < 1e-6))],
    ['no stretching: every target reachable', fr.every(f => ['l', 'r'].every(s => f.p[s + 'legReach'] <= 1 && f.p[s + 'armReach'] <= 1))],
    ['knees and elbows bend 0–150°, never backwards', j.every(x => ['l', 'r'].every(s => x[s + 'Knee'] >= -0.5 && x[s + 'Knee'] <= 150 && x[s + 'Elbow'] >= -0.5 && x[s + 'Elbow'] <= 150))],
    ['left and right are mirror images', fr.every(f => ['knee', 'elbow', 'wrist', 'ankle'].every(k => Math.abs(f.p['l' + k].x + f.p['r' + k].x) < 1e-6))],
    ['motion is smooth (no jumps between frames)', fr.every((f, i) => i === 0 || len(sub(f.p.rwrist, fr[i - 1].p.rwrist)) < 2.5)],
  ];
  if (d.name.startsWith('Bench')) {
    const bottom = fr.filter(f => f.phase === 'bottom')[0].p, top = fr[0].p;
    const a = sub(bottom.relbow, bottom.rsh), flare = (Math.atan2(Math.abs(a.x), a.z) * 180) / Math.PI;
    res.push(
      [`elbows ${flare.toFixed(0)}° from the body at the bottom (45–70°)`, flare >= 45 && flare <= 70],
      ['forearms vertical at the bottom (±5°) and the top (±12°)', angle(sub(bottom.rwrist, bottom.relbow), v(0, 1, 0)) <= 5 && angle(sub(top.rwrist, top.relbow), v(0, 1, 0)) <= 12],
      ['arms almost straight at the top (elbow ≤ 20°)', jointsOf(top).rElbow <= 20],
      ['dumbbells over the shoulders at the top', Math.abs(top.rwrist.x - top.rsh.x) <= 2 && Math.abs(top.rwrist.z - top.rsh.z) <= 2],
      ['elbows 0–8 below the bench top at the bottom, beside the bench', bottom.relbow.y <= BENCH_TOP && bottom.relbow.y >= BENCH_TOP - 8 && Math.abs(bottom.relbow.x) > BENCH_HALF],
      ['nothing passes through the bench', fr.every(f => ['l', 'r'].every(s => ['elbow', 'wrist', 'sh'].every(k => f.p[s + k].y >= BENCH_TOP - 0.5 || Math.abs(f.p[s + k].x) > BENCH_HALF + 4)))],
      ['feet flat on the floor, knees 60–110°', fr.every(f => Math.abs(f.p.rankle.y) < 1e-6) && j.every(x => x.rKnee >= 60 && x.rKnee <= 110)],
      ['press path ends slightly inward of the lowering path', (() => { const dn = fr.find(f => f.phase === 'down' && Math.abs(f.p.rwrist.y - (topY + wristB.y) / 2) < 1.5), up = fr.find(f => f.phase === 'up' && Math.abs(f.p.rwrist.y - (topY + wristB.y) / 2) < 1.5); return dn && up && up.p.rwrist.x < dn.p.rwrist.x; })()],
    );
  } else {
    const bottom = fr.filter(f => f.phase === 'bottom')[0], jb = jointsOf(bottom.p);
    const firstQ = fr.find(f => f.phase === 'down' && f.pose.lean >= 15);
    res.push(
      [`knees soft: ${jb.rKnee.toFixed(0)}° at the bottom (15–30°)`, jb.rKnee >= 15 && jb.rKnee <= 30],
      ['torso 45–75° forward at the bottom, back straight', bottom.pose.lean >= 45 && bottom.pose.lean <= 75],
      ['hips move back before the knees bend much', firstQ && jointsOf(firstQ.p).rKnee < 15 && firstQ.p.pelvis.z < -3],
      ['dumbbells stay over the feet all the way', fr.every(f => f.p.rwrist.z >= -6 && f.p.rwrist.z <= B.foot + 2)],
      ['dumbbells reach about the knees', bottom.p.rwrist.y <= bottom.p.rknee.y + 18],
      ['body balanced over the feet (centre of mass)', fr.every(f => { const p = f.p, cz = 0.2 * (p.rknee.z + p.rhip.z) / 2 + 0.1 * (p.rknee.z + p.rankle.z) / 2 + 0.5 * (p.pelvis.z + p.shoulderC.z) / 2 + 0.08 * p.head.z + 0.12 * p.rwrist.z; return cz >= -6 && cz <= B.foot; })],
      ['arms straight', j.every(x => x.rElbow <= 1)],
    );
  }
  return res;
}
export { topY, wristB, D, sh as benchShoulder };
