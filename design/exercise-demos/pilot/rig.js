// 3D exercise figure (mockup). Fixed bone lengths; limbs placed by two-bone IK (hand or ankle on a target,
// elbow or knee towards a hint) or by joint angles (arcs such as the lateral raise). Pure functions.
// World: x = the person's left/right, y = up, z = the way the person faces when standing.
// Proportions from anthropometric segment ratios (Drillis & Contini), body height ≈ 176.
export const B = { thigh: 43, shin: 43, torso: 51, neck: 8, head: 11, upper: 32, fore: 26, foot: 17, hipW: 9, shW: 19 };
export const v = (x, y, z) => ({ x, y, z });
export const add = (a, b) => v(a.x + b.x, a.y + b.y, a.z + b.z);
export const sub = (a, b) => v(a.x - b.x, a.y - b.y, a.z - b.z);
export const mul = (a, k) => v(a.x * k, a.y * k, a.z * k);
export const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
export const len = a => Math.sqrt(dot(a, a));
export const norm = a => mul(a, 1 / len(a));
export const angle = (a, b) => (Math.acos(Math.max(-1, Math.min(1, dot(norm(a), norm(b))))) * 180) / Math.PI;
const rad = d => (d * Math.PI) / 180;

// Body axes for a torso lean about the left–right axis (+ = forward, −90 = lying on the back, head towards −z).
export function axes(lean) {
  const L = rad(lean);
  return { up: v(0, Math.cos(L), Math.sin(L)), fwd: v(0, -Math.sin(L), Math.cos(L)), right: v(1, 0, 0) };
}

// Two-bone IK: root, target, bone lengths, hint (which way the middle joint points). Never stretches a bone.
export function ik(root, target, a, b, hint) {
  const d0 = sub(target, root), d = Math.min(len(d0), a + b - 1e-6), dir = norm(d0);
  const cosA = (a * a + d * d - b * b) / (2 * a * d), sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
  const h = norm(sub(hint, mul(dir, dot(hint, dir))));
  const mid = add(root, add(mul(dir, a * cosA), mul(h, a * sinA)));
  return { mid, end: add(mid, mul(norm(sub(add(root, mul(dir, d)), mid)), b)), reach: len(d0) / (a + b) };
}

/**
 * pose: { pelvis, lean, legs: { l: ankle, r: ankle }, kneeHint, arms: 'ik' → { l: hand, r: hand }, elbowHint(side)
 *         or arms: { elev, plane, bend } (angles, both sides mirrored), feet: direction the feet point }
 */
export function build(p) {
  const ax = axes(p.lean), P = p.pelvis, out = { ax, pelvis: P };
  out.shoulderC = add(P, mul(ax.up, B.torso));
  out.neck = add(out.shoulderC, mul(ax.up, B.neck));
  out.head = add(out.neck, mul(ax.up, B.head));
  for (const [s, k] of [['l', -1], ['r', 1]]) {
    // Shoulder blades: ret = pulled back (cm), elev = raised towards the ears (cm).
    const sc = p.scap || { ret: 0, elev: 0 };
    const hip = add(P, mul(ax.right, k * B.hipW)), sh = add(add(out.shoulderC, mul(ax.right, k * (B.shW - 0.4 * sc.ret))), add(mul(ax.fwd, -sc.ret), mul(ax.up, sc.elev)));
    const leg = ik(hip, p.legs[s], B.thigh, B.shin, p.kneeHint);
    out[s + 'hip'] = hip; out[s + 'knee'] = leg.mid; out[s + 'ankle'] = leg.end; out[s + 'legReach'] = leg.reach;
    out[s + 'toe'] = add(leg.end, mul(norm(p.feet || v(0, 0, 1)), B.foot));
    out[s + 'sh'] = sh;
    if (p.arms.dir) {
      // Straight arms hanging in a direction (dumbbells pulled close to the legs).
      const d = norm(p.arms.dir[s]);
      out[s + 'elbow'] = add(sh, mul(d, B.upper)); out[s + 'wrist'] = add(sh, mul(d, B.upper + B.fore)); out[s + 'armReach'] = 0;
    } else if (p.arms.elev != null) {
      // Angles: elevation from hanging (0) towards overhead (180) in a plane (0 = straight out to the side, 90 = forward).
      const e = rad(p.arms.elev), pl = rad(p.arms.plane), side = add(mul(ax.right, k * Math.cos(pl)), mul(ax.fwd, Math.sin(pl)));
      const dir = add(mul(ax.up, -Math.cos(e)), mul(side, Math.sin(e)));
      const down = add(mul(ax.up, -Math.sin(e)), mul(side, -Math.cos(e))); // towards the floor, in the same plane
      const elbow = add(sh, mul(dir, B.upper)), bt = rad(p.arms.bend);
      out[s + 'elbow'] = elbow; out[s + 'wrist'] = add(elbow, mul(add(mul(dir, Math.cos(bt)), mul(down, Math.sin(bt))), B.fore)); out[s + 'armReach'] = 0;
    } else {
      const arm = ik(sh, p.arms[s], B.upper, B.fore, p.elbowHint[s]);
      out[s + 'elbow'] = arm.mid; out[s + 'wrist'] = arm.end; out[s + 'armReach'] = arm.reach;
    }
  }
  return out;
}

// Interpolate two poses (numbers and vectors).
export function mix(a, b, k) {
  const m = (x, y) => (typeof x === 'number' ? x + (y - x) * k : x && typeof x === 'object' && 'x' in x ? v(m(x.x, y.x), m(x.y, y.y), m(x.z, y.z)) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).map(key => [key, m(x[key], y[key])])) : x);
  return { ...a, ...m(a, b) };
}
export const ease = k => 0.5 - 0.5 * Math.cos(Math.PI * k);

// Joint angles a physio would name (degrees).
export function jointsOf(f) {
  const out = {};
  for (const s of ['l', 'r']) {
    out[s + 'Knee'] = 180 - angle(sub(f[s + 'hip'], f[s + 'knee']), sub(f[s + 'ankle'], f[s + 'knee']));
    out[s + 'Elbow'] = 180 - angle(sub(f[s + 'sh'], f[s + 'elbow']), sub(f[s + 'wrist'], f[s + 'elbow']));
    out[s + 'Shoulder'] = angle(sub(f[s + 'elbow'], f[s + 'sh']), mul(f.ax.up, -1)); // 0 = arm along the body
    out[s + 'Hip'] = angle(sub(f[s + 'knee'], f[s + 'hip']), mul(f.ax.up, -1));
  }
  return out;
}
