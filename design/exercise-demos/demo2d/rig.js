// Exercise demo rig (mockup). A 2D figure with fixed bone lengths, posed by joint angles, so limbs can never
// stretch or bend the wrong way. Pure functions; the same code runs in the page and in the checks (node).
// World units: y up. Side view faces right (+x).
export const BONE = { shin: 44, thigh: 46, torso: 54, neck: 7, head: 10, upper: 30, fore: 27, foot: 20 };
const rad = d => (d * Math.PI) / 180;
const add = (p, l, sx, sy) => ({ x: p.x + l * sx, y: p.y + l * sy });

/**
 * Side view. Angles in degrees:
 *  shin  — tilt of knee above ankle from vertical (+ = knee forward)
 *  thigh — tilt of hip above knee from vertical (− = hip behind knee)
 *  torso — tilt of shoulder above hip from vertical (+ = leaning forward)
 *  arm   — upper arm from straight down (+ = forward, 180 = overhead)
 *  fore  — forearm from straight down (+ = forward)
 * root: 'ankle' (standing; ankle fixed at at) or 'hip' (seated/lying; hip fixed at at).
 */
export function side(a, root = 'ankle', at = { x: 0, y: 0 }) {
  const s = rad(a.shin), t = rad(a.thigh), b = rad(a.torso), u = rad(a.arm), f = rad(a.fore);
  let ankle, knee, hip;
  if (root === 'ankle') {
    ankle = at; knee = add(ankle, BONE.shin, Math.sin(s), Math.cos(s)); hip = add(knee, BONE.thigh, Math.sin(t), Math.cos(t));
  } else {
    hip = at; knee = add(hip, -BONE.thigh, Math.sin(t), Math.cos(t)); ankle = add(knee, -BONE.shin, Math.sin(s), Math.cos(s));
  }
  const shoulder = add(hip, BONE.torso, Math.sin(b), Math.cos(b));
  const neck = add(shoulder, BONE.neck, Math.sin(b), Math.cos(b));
  const head = add(neck, BONE.head, Math.sin(b), Math.cos(b));
  const elbow = add(shoulder, BONE.upper, Math.sin(u), -Math.cos(u));
  const wrist = add(elbow, BONE.fore, Math.sin(f), -Math.cos(f));
  const toe = add(ankle, BONE.foot, Math.cos(rad(a.foot || 0)), Math.sin(rad(a.foot || 0)));
  return { ankle, knee, hip, shoulder, neck, head, elbow, wrist, toe };
}
// Joint angles a physio would name (degrees).
export const joints = a => ({ knee: a.shin - a.thigh, hip: a.torso - a.thigh, shoulder: a.arm + a.torso, elbow: a.fore - a.arm });
export const LIMITS = { knee: [0, 150], hip: [-20, 140], shoulder: [-60, 185], elbow: [0, 150] };

/** Front view. abd = arm abduction from the side (0 = down, 90 = shoulder height); elbow = bend (0 = straight). */
export function front(a, at = { x: 0, y: 0 }) {
  const hipY = at.y + BONE.shin + BONE.thigh, sh = hipY + BONE.torso, w = 17, hw = 10;
  const pts = { lfoot: { x: at.x - hw, y: at.y }, rfoot: { x: at.x + hw, y: at.y }, lhip: { x: at.x - hw, y: hipY }, rhip: { x: at.x + hw, y: hipY },
    lsh: { x: at.x - w, y: sh }, rsh: { x: at.x + w, y: sh }, neck: { x: at.x, y: sh + BONE.neck }, head: { x: at.x, y: sh + BONE.neck + BONE.head } };
  for (const [side, dir] of [['l', -1], ['r', 1]]) {
    const ab = rad(a.abd), el = rad(a.abd - a.elbow);
    const e = add(pts[side + 'sh'], BONE.upper, dir * Math.sin(ab), -Math.cos(ab));
    pts[side + 'el'] = e; pts[side + 'wr'] = add(e, BONE.fore, dir * Math.sin(el), -Math.cos(el));
  }
  return pts;
}

export const dist = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
export const lerp = (a, b, k) => Object.fromEntries(Object.keys(a).map(key => [key, typeof a[key] === 'number' ? a[key] + (b[key] - a[key]) * k : a[key]]));
export const ease = k => 0.5 - 0.5 * Math.cos(Math.PI * k); // smooth start and stop
