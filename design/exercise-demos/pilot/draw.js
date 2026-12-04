// Pilot renderer: tapered limbs with soft light, hands and shoes, translucent target muscles, hex dumbbells,
// bench, floor shadow, an angle arc at the key moment. Pure SVG markup; no libraries.
import { v, add, sub, mul, dot, len, norm, B } from './rig.js';
import { BENCH_TOP } from './motions.js';

export const W = 300, H = 250;
const DIST = 700;
const MAT = {
  body: ['#f3f5f7', '#cdd2d8', '#7b838e'], shoe: ['#727a86', '#4b525c', '#2b3036'], metal: ['#e3e7eb', '#a1a9b3', '#59606a'],
  plate: ['#6a727d', '#454b54', '#23272c'], pad: ['#4a505a', '#33383f', '#1e2126'], muscle: ['#9af5d3', '#5fd0a6', '#2c8a68'],
};
const hex2 = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const shadeHex = (h, k) => '#' + hex2(h).map(c => Math.round(Math.min(255, c * k)).toString(16).padStart(2, '0')).join('');

export function camera({ yaw, pitch }) {
  const g = (yaw * Math.PI) / 180, d = (pitch * Math.PI) / 180;
  const f = p => {
    const x1 = p.x * Math.cos(g) - p.z * Math.sin(g), z1 = p.x * Math.sin(g) + p.z * Math.cos(g);
    const y2 = p.y * Math.cos(d) - z1 * Math.sin(d), z2 = z1 * Math.cos(d) + p.y * Math.sin(d);
    const k = DIST / (DIST - z2);
    return { x: x1 * k, y: y2 * k, z: z2, k };
  };
  f.dir = v(Math.sin(g) * Math.cos(d), Math.sin(d), Math.cos(g) * Math.cos(d)); // from the scene towards the camera
  return f;
}

// Everything in the scene for one frame, in world space.
export function scene(d, fr, load) {
  const p = fr.p, ax = p.ax, out = [];
  const cap = (a, b, r1, r2, mat, extra = {}) => out.push({ t: 'cap', a, b, r1, r2, mat, ...extra });
  const ball = (c, r, mat, extra = {}) => out.push({ t: 'ball', c, r, mat, ...extra });
  const poly = (pts, fill, extra = {}) => out.push({ t: 'poly', pts, fill, ...extra });
  const box = (x0, x1, y0, y1, z0, z1, mat) => {
    const P = (x, y, z) => v(x, y, z), [hi, mid, lo] = MAT[mat];
    poly([P(x0, y1, z0), P(x1, y1, z0), P(x1, y1, z1), P(x0, y1, z1)], hi, { n: v(0, 1, 0) });
    poly([P(x0, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1)], mid, { n: v(0, 0, 1) });
    poly([P(x0, y0, z0), P(x1, y0, z0), P(x1, y1, z0), P(x0, y1, z0)], mid, { n: v(0, 0, -1) });
    poly([P(x1, y0, z0), P(x1, y0, z1), P(x1, y1, z1), P(x1, y1, z0)], lo, { n: v(1, 0, 0) });
    poly([P(x0, y0, z0), P(x0, y0, z1), P(x0, y1, z1), P(x0, y1, z0)], lo, { n: v(-1, 0, 0) });
  };
  // Torso: pelvis → waist → chest → shoulders, plus hip and shoulder girdles for width.
  const waist = add(p.pelvis, mul(ax.up, 17)), chest = add(p.pelvis, mul(ax.up, 35));
  cap(p.pelvis, waist, 10.5, 9.2, 'body'); cap(waist, chest, 9.2, 11.8, 'body'); cap(chest, p.shoulderC, 11.8, 8.5, 'body');
  cap(p.lhip, p.rhip, 8.6, 8.6, 'body'); cap(p.lsh, p.rsh, 6.2, 6.2, 'body');
  cap(p.shoulderC, p.neck, 4.4, 4, 'body'); ball(p.head, B.head, 'body', { head: true });
  ball(add(add(p.head, mul(ax.fwd, B.head - 0.5)), mul(ax.up, -1.5)), 1.9, 'body', { nose: true, n: ax.fwd });
  for (const s of ['l', 'r']) {
    const fdir = norm(sub(p[s + 'wrist'], p[s + 'elbow']));
    cap(p[s + 'hip'], p[s + 'knee'], 8.2, 5.4, 'body'); ball(p[s + 'knee'], 5.2, 'body');
    cap(p[s + 'knee'], p[s + 'ankle'], 5.2, 3.6, 'body');
    cap(add(p[s + 'ankle'], mul(sub(p[s + 'toe'], p[s + 'ankle']), -0.22)), p[s + 'toe'], 4.1, 3.3, 'shoe');
    ball(p[s + 'sh'], 5.9, 'body'); cap(p[s + 'sh'], p[s + 'elbow'], 5.1, 3.9, 'body'); ball(p[s + 'elbow'], 3.9, 'body');
    cap(p[s + 'elbow'], p[s + 'wrist'], 4.0, 2.9, 'body');
    cap(p[s + 'wrist'], add(p[s + 'wrist'], mul(fdir, 7)), 3.5, 3.0, 'body'); // hand
    if (d.props.includes('db-x')) dumbbell(add(p[s + 'wrist'], mul(fdir, 4.5)), v(1, 0, 0));
  }
  function dumbbell(c, axis) {
    cap(add(c, mul(axis, -8)), add(c, mul(axis, 8)), 1.6, 1.6, 'metal');
    // hex plates as prisms, faces sorted with everything else
    const u = norm(Math.abs(axis.y) < 0.9 ? sub(v(0, 1, 0), mul(axis, axis.y)) : v(0, 0, 1)), w = v(axis.y * u.z - axis.z * u.y, axis.z * u.x - axis.x * u.z, axis.x * u.y - axis.y * u.x);
    for (const sgn of [-1, 1]) {
      const c0 = add(c, mul(axis, sgn * 6.5)), c1 = add(c, mul(axis, sgn * 11)), R = 6.4;
      const ring = c2 => Array.from({ length: 6 }, (_, i) => { const a = (Math.PI / 3) * i + Math.PI / 6; return add(c2, add(mul(u, R * Math.cos(a)), mul(w, R * Math.sin(a)))); });
      const r0 = ring(c0), r1 = ring(c1);
      poly(r1, MAT.plate[0], { n: mul(axis, sgn) }); poly(r0, MAT.plate[0], { n: mul(axis, -sgn) });
      for (let i = 0; i < 6; i++) { const j = (i + 1) % 6, mid = norm(sub(add(mul(add(r0[i], r0[j]), 0.5), mul(add(r1[i], r1[j]), 0.5)), mul(add(c0, c1), 1))); poly([r0[i], r0[j], r1[j], r1[i]], MAT.plate[1], { n: mid }); }
    }
  }
  // Target muscles: translucent, brighter at the hardest point of the rep.
  const alpha = 0.32 + 0.5 * load;
  for (const s of ['l', 'r']) {
    if (d.muscles.includes('chest')) {
      cap(add(add(p.shoulderC, mul(ax.up, -9)), mul(ax.fwd, 8.6)), add(add(p[s + 'sh'], mul(ax.fwd, 4.8)), mul(ax.up, -2)), 6.8, 4.4, 'muscle', { alpha, n: ax.fwd, bias: 4 });
      cap(add(add(p.shoulderC, mul(ax.up, -17)), mul(ax.fwd, 8.2)), add(add(p[s + 'sh'], mul(ax.fwd, 4.2)), mul(ax.up, -4)), 5.2, 3.6, 'muscle', { alpha, n: ax.fwd, bias: 4 });
    }
    if (d.muscles.includes('frontdelt')) ball(add(p[s + 'sh'], mul(ax.fwd, 3.4)), 3.8, 'muscle', { alpha: alpha * 0.8, n: ax.fwd, bias: 5 });
    if (d.muscles.includes('hams')) {
      const dir = norm(sub(p[s + 'knee'], p[s + 'hip'])), front = norm(sub(v(0, 0, 1), mul(dir, dir.z))), back = mul(front, -1);
      cap(add(add(p[s + 'hip'], mul(dir, 7)), mul(back, 5.4)), add(add(p[s + 'knee'], mul(dir, -7)), mul(back, 3.7)), 4.7, 3.2, 'muscle', { alpha, n: back, bias: 4 });
    }
    if (d.muscles.includes('glutes')) ball(add(add(p[s + 'hip'], mul(ax.fwd, -6.5)), mul(ax.up, -1.5)), 6.6, 'muscle', { alpha, n: mul(ax.fwd, -1), bias: 4 });
  }
  if (d.props.includes('bench')) {
    box(-13, 13, BENCH_TOP - 6, BENCH_TOP, -80, 14, 'pad');
    for (const z of [-60, 4]) { cap(v(0, 0, z), v(0, BENCH_TOP - 6, z), 2.3, 2.3, 'metal'); cap(v(-16, 0, z), v(16, 0, z), 2.3, 2.3, 'metal'); }
    cap(v(0, 26, -60), v(0, 26, 4), 2.1, 2.1, 'metal');
  }
  return out;
}

// Screen position of a capsule outline (tapered), sampled as a polygon.
function capsulePts(A, rA, Bp, rB) {
  const dx = Bp.x - A.x, dy = Bp.y - A.y, L = Math.hypot(dx, dy);
  if (L < Math.abs(rA - rB) + 0.01) { const [c, r] = rA > rB ? [A, rA] : [Bp, rB]; return Array.from({ length: 16 }, (_, i) => [c.x + r * Math.cos((i / 16) * 2 * Math.PI), c.y + r * Math.sin((i / 16) * 2 * Math.PI)]); }
  const ux = dx / L, uy = dy / L, al = Math.asin((rA - rB) / L), base = Math.atan2(uy, ux), pts = [];
  const arc = (c, r, a0, a1) => { const n = 10; for (let i = 0; i <= n; i++) { const a = a0 + ((a1 - a0) * i) / n; pts.push([c.x + r * Math.cos(a), c.y + r * Math.sin(a)]); } };
  arc(Bp, rB, base - Math.PI / 2 - al, base + Math.PI / 2 + al);          // far end, around B
  arc(A, rA, base + Math.PI / 2 + al, base + (3 * Math.PI) / 2 - al);     // near end, around A
  return pts;
}

let renderNo = 0; // every SVG gets its own gradient ids (several share one page)
export function render(d, fr, cam, frame, opts = {}) {
  const P = 'u' + (renderNo++).toString(36) + '_';
  const load = d.load(fr), items = scene(d, fr, load);
  const S = q => { const s = cam(q); return { x: frame.ox + s.x * frame.sc, y: frame.oy - s.y * frame.sc, z: s.z, k: s.k }; };
  const depth = it => it.t === 'poly' ? it.pts.reduce((a, q) => a + cam(q).z, 0) / it.pts.length : it.t === 'ball' ? cam(it.c).z : (cam(it.a).z + cam(it.b).z) / 2;
  const list = items.map((it, i) => ({ it, z: depth(it) + (it.bias || 0) + (it.nose ? 2 : 0), i }));
  const bodyZ = list.filter(x => x.it.mat === 'body').map(x => x.z), z0 = Math.min(...bodyZ), z1 = Math.max(...bodyZ);
  const dim = z => 0.8 + 0.2 * Math.max(0, Math.min(1, (z - z0) / (z1 - z0 || 1)));
  const L = [-0.55, -0.83]; // light from the upper left of the screen
  let defs = '', g = '', gid = 0;
  // floor and soft shadow
  const fl = [v(-90, 0, -120), v(90, 0, -120), v(90, 0, 120), v(-90, 0, 120)].map(S);
  g += `<polygon points="${fl.map(q => `${q.x.toFixed(1)},${q.y.toFixed(1)}`).join(' ')}" fill="url(#${P}floor)"/>`;
  const c = d.props.includes('bench') ? v(0, 0, -25) : mul(add(p0(fr.p.lankle), p0(fr.p.rankle)), 0.5), rx = d.props.includes('bench') ? 34 : 24, rz = d.props.includes('bench') ? 62 : 26;
  const sh = Array.from({ length: 28 }, (_, i) => S(v(c.x + rx * Math.cos((i / 28) * 2 * Math.PI), 0, c.z + rz * Math.sin((i / 28) * 2 * Math.PI))));
  g += `<polygon points="${sh.map(q => `${q.x.toFixed(1)},${q.y.toFixed(1)}`).join(' ')}" fill="url(#${P}shadow)"/>`;
  for (const { it, z } of list.sort((a, b) => a.z - b.z || a.i - b.i)) {
    const facing = it.n ? dot(it.n, cam.dir) : 1;
    if ((it.mat === 'muscle' || it.nose) && facing < -0.15) continue; // the far side stays hidden
    if (it.t === 'poly') {
      const pts = it.pts.map(S), lit = it.n ? Math.max(0, dot(it.n, norm(v(-0.4, 0.9, 0.3)))) : 0.5;
      g += `<polygon points="${pts.map(q => `${q.x.toFixed(1)},${q.y.toFixed(1)}`).join(' ')}" fill="${shadeHex(it.fill, 0.85 + 0.3 * lit)}" stroke="#0d0f12" stroke-width="0.6" stroke-linejoin="round"/>`;
      continue;
    }
    const [hi, mid, lo] = MAT[it.mat].map(col => shadeHex(col, it.mat === 'muscle' ? 1 : dim(z)));
    const op = it.alpha != null ? ` fill-opacity="${it.alpha.toFixed(2)}"` : '';
    if (it.t === 'ball') {
      const s = S(it.c), r = it.r * frame.sc * s.k, id = P + 'r' + gid++;
      defs += `<radialGradient id="${id}" cx="${(s.x + L[0] * r * 0.45).toFixed(1)}" cy="${(s.y + L[1] * r * 0.45).toFixed(1)}" r="${(r * 1.35).toFixed(1)}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${hi}"/><stop offset=".55" stop-color="${mid}"/><stop offset="1" stop-color="${lo}"/></radialGradient>`;
      g += `<circle cx="${s.x.toFixed(1)}" cy="${s.y.toFixed(1)}" r="${r.toFixed(1)}" fill="url(#${id})"${op}${it.mat === 'muscle' ? '' : ' stroke="#0d0f12" stroke-width="0.7"'}/>`;
      continue;
    }
    const a = S(it.a), b = S(it.b), ra = it.r1 * frame.sc * a.k, rb = it.r2 * frame.sc * b.k, pts = capsulePts(a, ra, b, rb);
    let nx = -(b.y - a.y), ny = b.x - a.x; const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
    if (nx * L[0] + ny * L[1] < 0) { nx = -nx; ny = -ny; }
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, R = Math.max(ra, rb), id = P + 'g' + gid++;
    defs += `<linearGradient id="${id}" x1="${(mx + nx * R).toFixed(1)}" y1="${(my + ny * R).toFixed(1)}" x2="${(mx - nx * R).toFixed(1)}" y2="${(my - ny * R).toFixed(1)}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${hi}"/><stop offset=".45" stop-color="${mid}"/><stop offset="1" stop-color="${lo}"/></linearGradient>`;
    g += `<path d="M${pts.map(q => `${q[0].toFixed(1)},${q[1].toFixed(1)}`).join('L')}Z" fill="url(#${id})"${op}${it.mat === 'muscle' ? ` stroke="#9af5d3" stroke-opacity="${(it.alpha * 0.6).toFixed(2)}" stroke-width="0.6"` : ' stroke="#0d0f12" stroke-width="0.7"'} stroke-linejoin="round"/>`;
  }
  if (opts.arc) g += opts.arc(S);
  defs += `<radialGradient id="${P}shadow" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#000" stop-opacity=".55"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
    <radialGradient id="${P}floor" cx=".5" cy=".45" r=".6"><stop offset="0" stop-color="#1d2229"/><stop offset="1" stop-color="#12151a"/></radialGradient>`;
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${d.name}"><defs>${defs}</defs>${g}</svg>`;
}
const p0 = q => v(q.x, 0, q.z);

// Fixed framing for a whole loop (the figure does not jump around).
export function framing(d, frames, cam) {
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
  for (const f of frames) for (const it of scene(d, f, 0)) for (const q of it.t === 'poly' ? it.pts : it.t === 'ball' ? [it.c] : [it.a, it.b]) { const s = cam(q); x0 = Math.min(x0, s.x); x1 = Math.max(x1, s.x); y0 = Math.min(y0, s.y); y1 = Math.max(y1, s.y); }
  const pad = 22, sc = Math.min((W - 2 * pad) / (x1 - x0), (H - 2 * pad) / (y1 - y0));
  return { sc, ox: (W - sc * (x1 - x0)) / 2 - sc * x0, oy: (H - sc * (y1 - y0)) / 2 + sc * y1 };
}

// Camera chosen by score: key parts must not overlap on screen, and the target muscle must face the camera.
export function bestCamera(d, frames) {
  const keys = ['head', 'lwrist', 'rwrist', 'lelbow', 'relbow', 'lknee', 'rknee', 'lsh', 'rsh', 'pelvis', 'lankle', 'rankle'];
  const linked = new Set(['lwrist-lelbow', 'rwrist-relbow', 'lelbow-lsh', 'relbow-rsh', 'lsh-rsh', 'lknee-lankle', 'rknee-rankle', 'lsh-head', 'rsh-head']);
  let best = null;
  for (let yaw = d.camRange.yaw[0]; yaw <= d.camRange.yaw[1]; yaw += 5) for (let pitch = d.camRange.pitch[0]; pitch <= d.camRange.pitch[1]; pitch += 5) {
    const cam = camera({ yaw, pitch }); let pen = 0;
    for (const f of frames) {
      const pts = keys.map(k => cam(f.p[k])), hgt = Math.max(...pts.map(q => q.y)) - Math.min(...pts.map(q => q.y)) || 1;
      for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) {
        if (linked.has(`${keys[i]}-${keys[j]}`) || linked.has(`${keys[j]}-${keys[i]}`)) continue;
        const dd = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y) / hgt; if (dd < 0.1) pen += (0.1 - dd) ** 2 * 100;
      }
      const n = d.muscles.includes('chest') ? f.p.ax.fwd : mul(f.p.ax.fwd, -1);
      pen += Math.max(0, 0.35 - dot(n, cam.dir)) * 2;
    }
    if (!best || pen < best.pen) best = { yaw, pitch, pen };
  }
  return best;
}
