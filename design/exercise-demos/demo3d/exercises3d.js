// Five 3D demos (mockup): start and end poses, camera, props, cues, and the checks each must pass.
import { B, v, add, sub, mul, len, angle, build, mix, jointsOf, dot, norm } from './rig3d.js';

const both = (x, y, z) => ({ l: v(-x, y, z), r: v(x, y, z) });
const BENCH_TOP = 44;

export const DEMOS = [
  {
    name: 'Romanian Deadlift (Dumbbell)', cam: { yaw: 62, pitch: 8 }, work: ['thigh', 'glute'], props: ['db-x'],
    cues: ['Hips back, back flat', 'Dumbbells close to the legs, soft knees'],
    start: { pelvis: v(0, 90, 0), lean: 0, legs: both(9, 0, 0), kneeHint: v(0, 0, 1), arms: { dir: both(0.02, -1, 0.02) } },
    end: { pelvis: v(0, 86.6, -14.9), lean: 65, legs: both(9, 0, 0), kneeHint: v(0, 0, 1), arms: { dir: both(0.07, -0.905, -0.423) } },
    checks: [
      ['knees soft: 15–30° at the bottom', (fr, j) => j.at(-1).rKnee >= 15 && j.at(-1).rKnee <= 30],
      ['torso 45–75° forward at the bottom, back straight', fr => fr.at(-1).pose.lean >= 45 && fr.at(-1).pose.lean <= 75],
      ['dumbbells stay over the feet', fr => fr.every(f => f.p.rwrist.z >= -6 && f.p.rwrist.z <= B.foot + 2)],
      ['dumbbells reach about the knees', fr => fr.at(-1).p.rwrist.y <= fr.at(-1).p.rknee.y + 18],
      ['body balanced over the feet', fr => fr.every(f => { const p = f.p, cz = 0.2 * (p.rknee.z + p.rhip.z) / 2 + 0.1 * (p.rknee.z + p.rankle.z) / 2 + 0.5 * (p.pelvis.z + p.shoulderC.z) / 2 + 0.08 * p.head.z + 0.12 * p.rwrist.z; return cz >= -6 && cz <= B.foot; })],
      ['arms stay straight (elbow ≤ 5°)', (fr, j) => j.every(x => x.rElbow <= 5)],
    ],
  },
  {
    name: 'Seated Cable Row', cam: { yaw: 58, pitch: 12 }, work: ['upper', 'back'], props: ['row'],
    cues: ['Chest up, pull the elbows back past the body', 'Torso stays still — no rocking'],
    start: { pelvis: v(0, 34, 0), lean: 12, legs: both(10, 30, 88.5), kneeHint: v(0, 1, 0), feet: v(0, 1, 0.25), arms: both(6, 70, 58), elbowHint: both(0.3, -0.3, -1) },
    end: { pelvis: v(0, 34, 0), lean: 0, legs: both(10, 30, 88.5), kneeHint: v(0, 1, 0), feet: v(0, 1, 0.25), arms: both(6, 62, 14), elbowHint: both(0.3, -0.3, -1) },
    checks: [
      ['torso between upright and 15° forward', fr => fr.every(f => f.pose.lean >= -5 && f.pose.lean <= 15)],
      ['knees softly bent (10–30°)', (fr, j) => j.every(x => x.rKnee >= 10 && x.rKnee <= 30)],
      ['elbows end behind the body', fr => fr.at(-1).p.relbow.z < fr.at(-1).p.rsh.z - 3],
      ['hands end at the belly, in front of the body', fr => { const p = fr.at(-1).p; return p.rwrist.z > p.rsh.z && p.rwrist.y < p.rsh.y && p.rwrist.y > p.pelvis.y; }],
    ],
  },
  {
    name: 'Lateral Raise (Dumbbell)', cam: { yaw: 28, pitch: 6 }, work: ['upper', 'delt'], props: ['db-z'],
    cues: ['Raise to shoulder height, not higher', 'Slightly in front of the body, elbows a little bent'],
    start: { pelvis: v(0, 90, 0), lean: 0, legs: both(9, 0, 0), kneeHint: v(0, 0, 1), arms: { elev: 8, plane: 25, bend: 10 } },
    end: { pelvis: v(0, 90, 0), lean: 0, legs: both(9, 0, 0), kneeHint: v(0, 0, 1), arms: { elev: 86, plane: 25, bend: 10 } },
    checks: [
      ['arms stop at about shoulder height (≤ 90°)', (fr, j) => j.every(x => x.rShoulder <= 90)],
      ['elbows a little bent (5–20°)', (fr, j) => j.every(x => x.rElbow >= 5 && x.rElbow <= 20)],
      ['arms rise in the scapular plane (20–30° in front)', fr => fr.every(f => { const a = sub(f.p.relbow, f.p.rsh); return Math.abs((Math.atan2(a.z, a.x) * 180) / Math.PI - 25) < 0.5 || Math.abs(a.x) + Math.abs(a.z) < 1; })],
      ['hands no higher than the elbows at the top', fr => fr.at(-1).p.rwrist.y <= fr.at(-1).p.relbow.y + 0.5],
    ],
  },
  {
    name: 'Lat Pulldown (Cable)', cam: { yaw: 34, pitch: 9 }, work: ['upper', 'back'], props: ['pulldown'],
    cues: ['Pull the bar to the upper chest', 'Elbows down to the sides; slight lean back'],
    start: { pelvis: v(0, 52, 0), lean: -15, legs: both(13, 0, 46), kneeHint: v(0, 1, 0.3), arms: both(36, 153.5, -2), elbowHint: both(1, -0.2, -0.1) },
    end: { pelvis: v(0, 52, 0), lean: -15, legs: both(13, 0, 46), kneeHint: v(0, 1, 0.3), arms: both(32, 107.2, -2), elbowHint: both(15, -22, 11.5) },
    checks: [
      ['arms nearly straight at the top (elbow ≤ 15°)', (fr, j) => j[0].rElbow <= 15],
      ['elbow bend ≤ 150°', (fr, j) => j.every(x => x.rElbow <= 150)],
      ['bar ends between chin and upper chest', fr => { const p = fr.at(-1).p; return p.rwrist.y <= p.neck.y + 4 && p.rwrist.y >= p.rsh.y - 14; }],
      ['forearms near vertical at the bottom (±25°)', fr => { const p = fr.at(-1).p; return angle(sub(p.rwrist, p.relbow), v(0, 1, 0)) <= 25; }],
      ['elbows end at the sides, below the shoulders', fr => { const p = fr.at(-1).p; return p.relbow.y < p.rsh.y - 15; }],
    ],
  },
  {
    name: 'Bench Press (Dumbbell)', cam: { yaw: 118, pitch: 28 }, work: ['upper', 'chest'], props: ['bench', 'db-x'],
    cues: ['Elbows about 45–60° from the body', 'Forearms vertical, lower to the sides of the chest'],
    start: { pelvis: v(0, BENCH_TOP + 9, 0), lean: -90, legs: both(24, 0, 38), kneeHint: v(0, 1, 0.2), feet: v(0, 0, 1), arms: both(17, 108, -50), elbowHint: both(1, -0.6, 0.6) },
    end: { pelvis: v(0, BENCH_TOP + 9, 0), lean: -90, legs: both(24, 0, 38), kneeHint: v(0, 1, 0.2), feet: v(0, 0, 1), arms: both(37.5, 66.5, -39.5), elbowHint: both(1, -0.8, 0.6) },
    checks: [
      ['forearms vertical at the top and bottom (±12°)', fr => [fr[0], fr.at(-1)].every(f => angle(sub(f.p.rwrist, f.p.relbow), v(0, 1, 0)) <= 12)],
      ['elbows 45–70° from the body at the bottom (not flared to 90°)', fr => { const p = fr.at(-1).p, a = sub(p.relbow, p.rsh); const flare = (Math.atan2(Math.abs(a.x), a.z) * 180) / Math.PI; return flare >= 45 && flare <= 70; }],
      ['dumbbells over the shoulders at the top', fr => { const p = fr[0].p; return Math.abs(p.rwrist.x - p.rsh.x) <= 4 && Math.abs(p.rwrist.z - p.rsh.z) <= 4; }],
      ['dumbbells at the sides of the lower chest at the bottom', fr => { const p = fr.at(-1).p; return p.rwrist.z > p.rsh.z && p.rwrist.z < p.rsh.z + 25 && Math.abs(p.rwrist.x) > B.shW; }],
      ['elbows just below the bench top at the bottom (0–12)', fr => { const y = fr.at(-1).p.relbow.y; return y <= BENCH_TOP && y >= BENCH_TOP - 12; }],
      ['feet flat on the floor, knees bent (60–110°)', (fr, j) => fr.every(f => Math.abs(f.p.rankle.y) < 1e-6) && j.every(x => x.rKnee >= 60 && x.rKnee <= 110)],
    ],
  },
];

export function framesOf(d, n = 24) {
  const out = [];
  for (let i = 0; i <= n; i++) { const pose = mix(d.start, d.end, i / n); out.push({ pose, p: build(pose) }); }
  return out;
}

const BONES = [['lhip', 'lknee', B.thigh], ['lknee', 'lankle', B.shin], ['rhip', 'rknee', B.thigh], ['rknee', 'rankle', B.shin], ['lsh', 'lelbow', B.upper], ['lelbow', 'lwrist', B.fore], ['rsh', 'relbow', B.upper], ['relbow', 'rwrist', B.fore], ['pelvis', 'shoulderC', B.torso]];
export function check(d) {
  const fr = framesOf(d), j = fr.map(f => jointsOf(f.p)), res = [];
  res.push(['bone lengths never change (3D)', fr.every(f => BONES.every(([a, b, L]) => Math.abs(len(sub(f.p[a], f.p[b])) - L) < 1e-6))]);
  res.push(['every hand and foot target is reachable (no stretching)', fr.every(f => ['l', 'r'].every(s => f.p[s + 'legReach'] <= 1 && f.p[s + 'armReach'] <= 1))]);
  res.push(['knees and elbows bend 0–150°, never backwards', j.every(x => ['l', 'r'].every(s => x[s + 'Knee'] >= -0.5 && x[s + 'Knee'] <= 150 && x[s + 'Elbow'] >= -0.5 && x[s + 'Elbow'] <= 150))]);
  res.push(['left and right are mirror images', fr.every(f => ['knee', 'elbow', 'wrist', 'ankle'].every(k => Math.abs(f.p['l' + k].x + f.p['r' + k].x) < 1e-6 && Math.abs(f.p['l' + k].y - f.p['r' + k].y) < 1e-6))]);
  for (const [label, fn] of d.checks) res.push([label, !!fn(fr, j)]);
  return res;
}
export { BENCH_TOP };
