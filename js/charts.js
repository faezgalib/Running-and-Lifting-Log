// Hand-written SVG charts. Drag a finger along a chart to read any point; the reading replaces the line above it.
import { esc } from './util.js';

const W = 350, P = { l: 4, r: 40, t: 14, b: 24 };
export const STEPS = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000];

// Y axis with round numbers: the smallest step from `steps` that needs at most `maxN` intervals.
// 13.5–17.5 kg → 12, 14, 16, 18. Always whole numbers with the default steps.
export function niceAxis(min, max, steps = STEPS, maxN = 4) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { lo: 0, hi: 1, ticks: [0, 1] }; // without this a broken value would loop forever
  if (min === max) { min -= steps[0]; max += steps[0]; }
  let list = steps, step;
  for (;;) { step = list.find(s => Math.ceil(max / s) - Math.floor(min / s) <= maxN); if (step) break; list = list.map(s => s * 10); }
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step, ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(v);
  return { lo, hi, ticks };
}
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dm = d => `${d.getDate()} ${MON[d.getMonth()]}`;
const f = n => n.toFixed(1);
let gid = 0;

/** One line over time. points: [{x: Date, y, color?, shape?, label}]. `label` may hold <b>…</b> (already escaped by the caller). */
export function lineChart(series, { yLabel = '', yFmt = v => String(Math.round(v)), height = 210, invert = false, steps = STEPS, hint = '', dots = true, trend = false } = {}) {
  const s = series[0], pts = s.points.filter(p => Number.isFinite(p.y)).sort((a, b) => a.x - b.x), id = `g${++gid}`;
  if (!pts.length) return '<p class="muted">Not enough data yet.</p>';
  let x0 = +pts[0].x, x1 = +pts.at(-1).x; if (x0 === x1) { x0 -= 864e5; x1 += 864e5; }
  const ys = pts.map(p => p.y), ax = niceAxis(Math.min(...ys), Math.max(...ys), steps), h = height;
  const X = x => P.l + (+x - x0) / (x1 - x0) * (W - P.l - P.r), Y = y => { const t = (y - ax.lo) / (ax.hi - ax.lo); return invert ? P.t + t * (h - P.t - P.b) : h - P.b - t * (h - P.t - P.b); };
  let g = ax.ticks.map(t => `<line class="grid" x1="0" x2="${W - P.r + 6}" y1="${f(Y(t))}" y2="${f(Y(t))}"/><text class="ax" x="${W}" y="${f(Y(t) + 4)}" text-anchor="end">${esc(yFmt(t))}</text>`).join('');
  g += `<text class="ax" x="0" y="${h - 4}">${dm(new Date(x0))}</text><text class="ax" x="${W - P.r + 6}" y="${h - 4}" text-anchor="end">${dm(new Date(x1))}</text>`;
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${f(X(p.x))} ${f(Y(p.y))}`).join('');
  if (pts.length > 1 && !trend) g += `<defs><linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${s.color}" stop-opacity=".22"/><stop offset="1" stop-color="${s.color}" stop-opacity="0"/></linearGradient></defs><path class="late" d="${line}L${f(X(pts.at(-1).x))} ${h - P.b}L${f(X(pts[0].x))} ${h - P.b}Z" fill="url(#${id})"/><path class="ln" pathLength="1" d="${line}" fill="none" stroke="${s.color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`;
  // trend: points stay quiet, a moving average carries the message (pace).
  if (trend && pts.length > 3) { const av = pts.map((p, i) => { const w = pts.slice(Math.max(0, i - 4), i + 5); return { x: p.x, y: w.reduce((a, q) => a + q.y, 0) / w.length }; }); g += `<path class="ln" pathLength="1" d="${av.map((p, i) => `${i ? 'L' : 'M'}${f(X(p.x))} ${f(Y(p.y))}`).join('')}" fill="none" stroke="${s.color}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`; }
  g += `<line class="guide" y1="${P.t}" y2="${h - P.b}" x1="0" x2="0"/>`;
  const last = pts.length - 1;
  pts.forEach((p, i) => {
    const c = p.color || s.color, at = `cx="${f(X(p.x))}" cy="${f(Y(p.y))}" data-tip="${esc(p.label || '')}"`;
    if (p.shape === 'hollow') g += `<circle class="late" ${at} r="3.4" fill="var(--bg)" stroke="${c}" stroke-width="1.8"/>`;
    else if (p.shape === 'ring') g += `<circle class="late" ${at} r="5" fill="var(--text)"/>`;
    else if (p.pb) g += `<circle class="late" ${at} r="5" fill="${c}" stroke="var(--text)" stroke-width="2"/>`;
    else if (i === last && !trend) g += `<circle class="late" ${at} r="6" fill="${c}" stroke="var(--bg)" stroke-width="3"/>`;
    else g += `<circle class="late" ${at} r="${dots ? 3.2 : 2.4}" fill="${c}" ${trend ? 'fill-opacity=".55"' : ''}/>`;
  });
  return `<div class="chartbox"><p class="read" data-rest="${esc(hint)}">${hint}</p><svg class="chart scrub" viewBox="0 0 ${W} ${h}" role="img" aria-label="${esc(yLabel)}">${g}</svg></div>`;
}

/** This period against the one before, both added up day by day. The gap at the end is the difference. */
// prev = null: no period before to compare with, so only this period is drawn.
export function compareChart(cur, prev, { color, fmt, tips, from, to, height = 216, hint = '' }) {
  const n = cur.length, h = height, R = 52, max = Math.max(cur.at(-1), prev ? prev.at(-1) : 0, 1) * 1.04;
  const X = i => i / (n - 1) * (W - R), Y = v => h - P.b - v / max * (h - P.t - P.b);
  const path = a => a.map((v, i) => `${i ? 'L' : 'M'}${f(X(i))} ${f(Y(v))}`).join('');
  const gap = path(cur) + (prev || cur.map(() => 0)).map((v, i) => [v, i]).reverse().map(([v, i]) => `L${f(X(i))} ${f(Y(v))}`).join('') + 'Z';
  let yc = Y(cur.at(-1)), yp = prev ? Y(prev.at(-1)) : 0, tc = yc, tp = yp;
  if (prev && Math.abs(tc - tp) < 20) { const m = (tc + tp) / 2, up = tc <= tp ? -1 : 1; tc = m + up * 10; tp = m - up * 10; }
  const g = `<line class="grid" x1="0" x2="${W - R}" y1="${h - P.b}" y2="${h - P.b}"/><path class="late" d="${gap}" fill="${color}" fill-opacity=".13"/>
    ${prev ? `<path d="${path(prev)}" fill="none" stroke="#5a666d" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>` : ''}<path class="ln" pathLength="1" d="${path(cur)}" fill="none" stroke="${color}" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round"/>
    <line class="guide" y1="${P.t}" y2="${h - P.b}" x1="0" x2="0"/>${prev ? `<circle cx="${W - R}" cy="${f(yp)}" r="4" fill="#5a666d"/>` : ''}<circle class="late" cx="${W - R}" cy="${f(yc)}" r="6" fill="${color}" stroke="var(--bg)" stroke-width="3"/>
    <text class="end late" x="${W - R + 11}" y="${f(tc + 5)}" fill="${color}">${esc(fmt(cur.at(-1)))}</text>${prev ? `<text class="end" x="${W - R + 11}" y="${f(tp + 5)}" fill="var(--muted)">${esc(fmt(prev.at(-1)))}</text>` : ''}
    <text class="ax" x="0" y="${h - 4}">${esc(from)}</text><text class="ax" x="${W - R}" y="${h - 4}" text-anchor="end">${esc(to)}</text>
    ${tips.map((t, i) => `<circle cx="${f(X(i))}" cy="${f(Y(cur[i]))}" r="0" fill="${color}" data-tip="${esc(t)}"/>`).join('')}`;
  return `<div class="chartbox"><p class="read" data-rest="${esc(hint)}">${hint}</p><svg class="chart scrub" viewBox="0 0 ${W} ${h}" role="img" aria-label="${prev ? 'This period against the one before' : 'This period, day by day'}">${g}</svg></div>`;
}

let held = null;
const release = () => { if (!held) return; const { box, read, hit } = held; held = null; box.classList.remove('on'); hit?.classList.remove('hit'); read.innerHTML = read.dataset.rest; };
export function chartTap(ev) {
  const svg = ev.target.closest && ev.target.closest('svg.scrub');
  if (!svg) { release(); return false; }
  const box = svg.parentElement, pts = [...svg.querySelectorAll('circle[data-tip]')]; if (!pts.length) return true;
  if (held && held.box !== box) release();
  const b = svg.getBoundingClientRect(), x = (ev.clientX - b.left) / b.width * W;
  const near = pts.reduce((a, c) => (Math.abs(c.getAttribute('cx') - x) < Math.abs(a.getAttribute('cx') - x) ? c : a));
  const read = box.querySelector('.read');
  if (held?.hit !== near) { held?.hit?.classList.remove('hit'); near.classList.add('hit'); }
  held = { box, read, hit: near }; box.classList.add('on'); read.innerHTML = near.dataset.tip;
  const gl = svg.querySelector('.guide'); gl.setAttribute('x1', near.getAttribute('cx')); gl.setAttribute('x2', near.getAttribute('cx'));
  return true;
}
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', ev => { if (ev.target.closest?.('svg.scrub')) chartTap(ev); });
  document.addEventListener('pointermove', ev => { if (held && (ev.buttons || ev.pointerType === 'touch') && ev.target.closest?.('svg.scrub')) chartTap(ev); });
}
