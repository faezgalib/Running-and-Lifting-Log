// Draws a 3D pose as SVG (mockup): perspective camera, back-to-front order, far side a shade darker.
import { v, add, sub, mul, norm, B } from './rig3d.js';
import { BENCH_TOP } from './exercises3d.js';
const W = 260, H = 240, DIST = 650, BG = '#12151a';
const mixc = (a, b, t) => '#' + [0, 2, 4].map(i => Math.round(parseInt(a.slice(1 + i, 3 + i), 16) * (1 - t) + parseInt(b.slice(1 + i, 3 + i), 16) * t).toString(16).padStart(2, '0')).join('');
const BODY = ['#5d636d', '#e6e9ed'], WORK = ['#2b6a54', '#72e3b9'], PROP = ['#3a4049', '#8f98a3'];

export function camera(cam) {
  const g = (cam.yaw * Math.PI) / 180, d = (cam.pitch * Math.PI) / 180;
  return p => {
    const x1 = p.x * Math.cos(g) - p.z * Math.sin(g), z1 = p.x * Math.sin(g) + p.z * Math.cos(g);
    const y2 = p.y * Math.cos(d) - z1 * Math.sin(d), z2 = z1 * Math.cos(d) + p.y * Math.sin(d);
    const k = DIST / (DIST - z2);
    return { x: x1 * k, y: y2 * k, z: z2, k };
  };
}

// Everything to draw for one frame, in world space: capsules (a, b, width, palette) and polygons.
function items(d, p) {
  const work = k => d.work.includes(k), out = [];
  const cap = (a, b, w, pal) => out.push({ t: 'c', a, b, w, pal });
  const poly = (pts, pal, solid) => out.push({ t: 'p', pts, pal, solid });
  const box = (x0, x1, y0, y1, z0, z1, pal) => {
    const P = (x, y, z) => v(x, y, z);
    poly([P(x0, y1, z0), P(x1, y1, z0), P(x1, y1, z1), P(x0, y1, z1)], pal, 1);
    poly([P(x0, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1)], pal, 0.8);
    poly([P(x1, y0, z0), P(x1, y0, z1), P(x1, y1, z1), P(x1, y1, z0)], pal, 0.65);
    poly([P(x0, y0, z0), P(x0, y0, z1), P(x0, y1, z1), P(x0, y1, z0)], pal, 0.65);
  };
  for (const s of ['l', 'r']) {
    cap(p[s + 'hip'], p[s + 'knee'], 12, work('thigh') ? WORK : BODY);
    cap(p[s + 'knee'], p[s + 'ankle'], 10, BODY);
    cap(p[s + 'ankle'], p[s + 'toe'], 7, BODY);
    cap(p[s + 'sh'], p[s + 'elbow'], 10, work('upper') ? WORK : BODY);
    cap(p[s + 'elbow'], p[s + 'wrist'], 8, BODY);
  }
  cap(p.pelvis, p.shoulderC, 22, work('back') || work('chest') ? WORK : BODY);
  cap(p.lhip, p.rhip, 14, BODY); cap(p.lsh, p.rsh, 13, BODY);
  cap(p.shoulderC, p.neck, 8, BODY); out.push({ t: 'h', a: p.head, r: B.head, pal: BODY });
  const db = (c, axis) => { const ax = norm(axis); cap(add(c, mul(ax, -7)), add(c, mul(ax, 7)), 4, PROP); cap(add(c, mul(ax, -8)), add(c, mul(ax, -5)), 11, PROP); cap(add(c, mul(ax, 5)), add(c, mul(ax, 8)), 11, PROP); };
  if (d.props.includes('db-x')) for (const s of ['l', 'r']) db(p[s + 'wrist'], v(1, 0, 0));
  if (d.props.includes('db-z')) for (const s of ['l', 'r']) db(p[s + 'wrist'], v(0, 0, 1));
  if (d.props.includes('bench')) { box(-12, 12, BENCH_TOP - 6, BENCH_TOP, -74, 16, PROP); box(-3, 3, 0, BENCH_TOP - 6, -60, -54, PROP); box(-3, 3, 0, BENCH_TOP - 6, 4, 10, PROP); }
  if (d.props.includes('row')) {
    box(-14, 14, 18, 30, -22, 16, PROP); box(-17, 17, 10, 54, 92, 96, PROP);
    const mid = mul(add(p.lwrist, p.rwrist), 0.5); cap(p.lwrist, p.rwrist, 4, PROP);
    out.push({ t: 'l', a: mid, b: v(0, 34, 100) }); out.push({ t: 'o', a: v(0, 34, 100), r: 5 });
  }
  if (d.props.includes('pulldown')) {
    box(-18, 18, 34, 46, -16, 16, PROP); box(-3, 3, 0, 34, -3, 3, PROP); cap(v(-22, 55, 40), v(22, 55, 40), 10, PROP);
    const bl = add(p.lwrist, v(-10, 0, 0)), br = add(p.rwrist, v(10, 0, 0)); cap(bl, br, 4, PROP);
    out.push({ t: 'l', a: mul(add(bl, br), 0.5), b: v(0, 214, -2) }); out.push({ t: 'o', a: v(0, 214, -2), r: 5 });
  }
  return out;
}

export function bounds(d, frames) {
  const cam = camera(d.cam); let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
  for (const f of frames) for (const it of items(d, f.p)) if (it.t !== 'o' && it.t !== 'l') for (const q of it.t === 'p' ? it.pts : [it.a, it.b].filter(Boolean)) { const s = cam(q); x0 = Math.min(x0, s.x); x1 = Math.max(x1, s.x); y0 = Math.min(y0, s.y); y1 = Math.max(y1, s.y); }
  for (const z of [-60, 100]) for (const x of [-60, 60]) { const s = cam(v(x, 0, z)); y0 = Math.min(y0, s.y); }
  return { x0, x1, y0, y1 };
}

export function svg3d(d, f, bb) {
  const cam = camera(d.cam), pad = 14;
  const sc = Math.min((W - 2 * pad) / (bb.x1 - bb.x0), (H - 2 * pad) / (bb.y1 - bb.y0));
  const ox = (W - sc * (bb.x1 - bb.x0)) / 2 - sc * bb.x0, oy = (H - sc * (bb.y1 - bb.y0)) / 2 + sc * bb.y1;
  const S = q => { const s = cam(q); return { x: ox + s.x * sc, y: oy - s.y * sc, z: s.z, k: s.k }; };
  const list = items(d, f.p).map(it => ({ it, z: it.t === 'p' ? it.pts.reduce((a, q) => a + cam(q).z, 0) / it.pts.length : it.t === 'h' || it.t === 'o' ? cam(it.a).z : (cam(it.a).z + cam(it.b).z) / 2 }));
  const zs = list.filter(x => x.it.pal === BODY || x.it.pal === WORK).map(x => x.z), zmin = Math.min(...zs), zmax = Math.max(...zs);
  const shade = (pal, z) => mixc(pal[0], pal[1], 0.45 + 0.55 * Math.max(0, Math.min(1, (z - zmin) / (zmax - zmin || 1))));
  // Floor first, then everything back to front.
  const fl = [v(-70, 0, -95), v(70, 0, -95), v(70, 0, 115), v(-70, 0, 115)].map(S);
  let g = `<polygon points="${fl.map(q => `${q.x.toFixed(1)},${q.y.toFixed(1)}`).join(' ')}" fill="#161a20"/>`;
  for (const { it, z } of list.sort((a, b) => a.z - b.z)) {
    if (it.t === 'c') { const a = S(it.a), b = S(it.b), w = it.w * sc * (a.k + b.k) / 2, c = shade(it.pal, z); g += `<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="${BG}" stroke-width="${(w + 2.4).toFixed(1)}" stroke-linecap="round"/><line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="${c}" stroke-width="${w.toFixed(1)}" stroke-linecap="round"/>`; }
    else if (it.t === 'h') { const a = S(it.a); g += `<circle cx="${a.x.toFixed(1)}" cy="${a.y.toFixed(1)}" r="${(it.r * sc * a.k).toFixed(1)}" fill="${shade(it.pal, z)}" stroke="${BG}" stroke-width="2"/>`; }
    else if (it.t === 'p') { const pts = it.pts.map(S); g += `<polygon points="${pts.map(q => `${q.x.toFixed(1)},${q.y.toFixed(1)}`).join(' ')}" fill="${mixc('#1d2128', '#3a414b', it.solid)}" stroke="${BG}" stroke-width="1" stroke-linejoin="round"/>`; }
    else if (it.t === 'l') { const a = S(it.a), b = S(it.b); g += `<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="#7a828d" stroke-width="1.4"/>`; }
    else if (it.t === 'o') { const a = S(it.a); g += `<circle cx="${a.x.toFixed(1)}" cy="${a.y.toFixed(1)}" r="${(it.r * sc).toFixed(1)}" fill="none" stroke="#7a828d" stroke-width="2"/>`; }
  }
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${d.name}">${g}</svg>`;
}
