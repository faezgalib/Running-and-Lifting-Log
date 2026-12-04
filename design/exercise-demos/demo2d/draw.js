// Draws a posed figure as SVG markup (mockup). World y is up; the SVG flips it.
import { BONE } from './rig.js';
import { frontPose } from './exercises.js';
const C = { body: '#d9dde3', work: '#5fd0a6', prop: '#7a828d', floor: '#2a2f37', plate: '#9aa2ad' };
const W = 240, H = 230, OX = 110, OY = 14; // world (0,0) sits at (OX, H − OY)
const X = x => (OX + x).toFixed(1), Y = y => (H - OY - y).toFixed(1);
const line = (a, b, color, w = 5) => `<line x1="${X(a.x)}" y1="${Y(a.y)}" x2="${X(b.x)}" y2="${Y(b.y)}" stroke="${color}" stroke-width="${w}" stroke-linecap="round"/>`;
const BG = '#14171c';
const limb = (a, b, color, w) => line(a, b, BG, w + 3) + line(a, b, color, w);
const dot = (p, r, fill) => `<circle cx="${X(p.x)}" cy="${Y(p.y)}" r="${r}" fill="${fill}"/>`;
const rect = (x, y, w, h, fill, r = 3) => `<rect x="${X(x)}" y="${Y(y + h)}" width="${w}" height="${h}" rx="${r}" fill="${fill}"/>`;
const dbSide = p => `<circle cx="${X(p.x)}" cy="${Y(p.y)}" r="6.5" fill="none" stroke="${C.plate}" stroke-width="3.5"/>`;
const dbFront = (p, dir) => line({ x: p.x - 7, y: p.y }, { x: p.x + 7, y: p.y }, C.plate, 3) + line({ x: p.x - 7, y: p.y - 5 }, { x: p.x - 7, y: p.y + 5 }, C.plate, 5) + line({ x: p.x + 7, y: p.y - 5 }, { x: p.x + 7, y: p.y + 5 }, C.plate, 5);

export function svgOf(d, f) {
  const p = f.p, hi = k => (d.work.includes(k) ? C.work : C.body);
  let g = line({ x: -100, y: 0 }, { x: 125, y: 0 }, C.floor, 2);
  if (d.view === 'side') {
    if (d.prop === 'cable-row') {
      g += rect(-22, 18, 40, 12, C.floor) + rect(84, 0, 8, 48, C.floor, 2); // seat, foot plate
      g += line(p.wrist, { x: 104, y: 40 }, C.prop, 2) + `<circle cx="${X(104)}" cy="${Y(40)}" r="5" fill="none" stroke="${C.prop}" stroke-width="2.5"/>`;
    }
    g += limb(p.ankle, p.toe, C.body, 6) + limb(p.ankle, p.knee, hi('shin'), 8) + limb(p.knee, p.hip, hi('thigh'), 10);
    g += limb(p.hip, p.shoulder, hi('torso'), 15) + limb(p.shoulder, p.neck, C.body, 7) + `<circle cx="${X(p.head.x)}" cy="${Y(p.head.y)}" r="${BONE.head}" fill="${C.body}" stroke="${BG}" stroke-width="3"/>`;
    g += limb(p.shoulder, p.elbow, hi('upper'), 8) + limb(p.elbow, p.wrist, hi('fore'), 7);
    if (d.prop === 'db-hang') g += dbSide(p.wrist);
    if (d.prop === 'cable-row') g += line({ x: p.wrist.x, y: p.wrist.y - 5 }, { x: p.wrist.x, y: p.wrist.y + 5 }, C.plate, 4);
  } else {
    const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    if (d.prop === 'pulldown') {
      g += rect(-26, 34, 52, 12, C.floor) + line({ x: 0, y: 0 }, { x: 0, y: 34 }, C.floor, 4);
      g += rect(-24, 52, 48, 7, C.floor, 4); // knee pad
      const bl = { x: p.lwr.x - 10, y: p.lwr.y }, br = { x: p.rwr.x + 10, y: p.rwr.y };
      g += line(mid(bl, br), { x: 0, y: 212 }, C.prop, 2) + `<circle cx="${X(0)}" cy="${Y(212)}" r="5" fill="none" stroke="${C.prop}" stroke-width="2.5"/>`;
      g += limb(p.lknee, p.lfoot, C.body, 8) + limb(p.rknee, p.rfoot, C.body, 8) + dot(p.lknee, 5.5, C.body) + dot(p.rknee, 5.5, C.body);
      g += line(bl, br, C.plate, 4);
    } else {
      g += limb(p.lfoot, p.lhip, C.body, 9) + limb(p.rfoot, p.rhip, C.body, 9);
    }
    const hipC = mid(p.lhip, p.rhip);
    // torso as one soft shape: shoulders wider than hips
    const T = [p.lsh, p.rsh, p.rhip, p.lhip].map(q => `${X(q.x)},${Y(q.y)}`).join(' ');
    g += `<polygon points="${T}" fill="${C.body}" stroke="${BG}" stroke-width="3" stroke-linejoin="round"/>` + limb(p.lsh, p.rsh, C.body, 9) + limb(p.lhip, p.rhip, C.body, 9);
    g += limb({ x: 0, y: p.lsh.y }, p.neck, C.body, 7) + `<circle cx="${X(p.head.x)}" cy="${Y(p.head.y)}" r="${BONE.head}" fill="${C.body}" stroke="${BG}" stroke-width="3"/>`;
    for (const s2 of ['l', 'r']) g += limb(p[s2 + 'sh'], p[s2 + 'el'], hi('upper'), 8) + limb(p[s2 + 'el'], p[s2 + 'wr'], hi('fore'), 7);
    if (d.prop === 'db-front') g += dbFront(p.lwr) + dbFront(p.rwr);
  }
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${d.name}">${g}</svg>`;
}
export { frontPose };
