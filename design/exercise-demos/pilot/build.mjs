// Pilot output: live page (video), stills (4 phases + second camera), panel at phone width, old vs new.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
import { PILOTS, sample, loopSeconds, checks, BENCH_TOP } from './motions.js';
import { camera, render, framing, bestCamera, W, H } from './draw.js';
import { v, add, mul, sub } from './rig.js';
import * as OLD from '../demo3d/exercises3d.js';
import { svg3d, bounds } from '../demo3d/draw3d.js';
const D = path.dirname(new URL(import.meta.url).pathname);
const { chromium } = createRequire(import.meta.url)('playwright');
const FPS = 30;

const out = PILOTS.map(d => {
  const n = Math.round(loopSeconds(d) * FPS), frames = Array.from({ length: n }, (_, i) => sample(d, i / FPS));
  const keyFrames = frames.filter((_, i) => i % 8 === 0);
  const best = bestCamera(d, keyFrames), cam = camera(best), fr = framing(d, frames, cam);
  // Angle arc for the bench at the bottom: elbow flare measured in the bench plane.
  const arc = f => S => {
    if (!d.name.startsWith('Bench') || d.load(f) < 0.93) return '';
    const s = 'r', sh = f.p[s + 'sh'], a = sub(f.p[s + 'elbow'], sh), F = Math.atan2(Math.abs(a.x), a.z), y = sh.y + 0.5;
    const P = th => S(v(sh.x + 14 * Math.sin(th), y, sh.z + 14 * Math.cos(th)));
    const pts = Array.from({ length: 13 }, (_, i) => P((F * i) / 12));
    const e1 = S(v(sh.x, y, sh.z + 21)), e2 = S(v(sh.x + 21 * Math.sin(F), y, sh.z + 21 * Math.cos(F))), c0 = S(v(sh.x, y, sh.z)), lab = S(v(sh.x + 31 * Math.sin(F / 2), y, sh.z + 31 * Math.cos(F / 2)));
    return `<g stroke="#9af5d3" fill="none" stroke-width="1.1"><line x1="${c0.x}" y1="${c0.y}" x2="${e1.x}" y2="${e1.y}" stroke-dasharray="2 2"/><line x1="${c0.x}" y1="${c0.y}" x2="${e2.x}" y2="${e2.y}" stroke-dasharray="2 2"/><polyline points="${pts.map(q => `${q.x.toFixed(1)},${q.y.toFixed(1)}`).join(' ')}"/></g><rect x="${(lab.x - 13).toFixed(1)}" y="${(lab.y - 9).toFixed(1)}" width="26" height="13" rx="6" fill="#0d0f12" fill-opacity=".85"/><text x="${lab.x.toFixed(1)}" y="${(lab.y + 1).toFixed(1)}" fill="#9af5d3" font-size="9.5" font-family="system-ui" font-weight="600" text-anchor="middle">${Math.round((F * 180) / Math.PI)}°</text>`;
  };
  const svgs = frames.map(f => render(d, f, cam, fr, { arc: arc(f) }));
  return { d, frames, svgs, cues: frames.map(f => f.cue), best, cam, fr, arc, checks: checks(d) };
});
for (const o of out) console.log(o.d.name, 'camera', o.best, 'checks', o.checks.filter(c => c[1]).length + '/' + o.checks.length);

const css = `body{margin:0;background:#0b0d10;color:#e9eaec;font:15px/1.45 system-ui,Roboto,sans-serif}
.card{background:#14171c;border:1px solid #2a2f37;border-radius:18px;padding:12px 14px}.card h3{margin:0 0 4px;font-size:15px}
.cue{min-height:22px;font-size:13.5px;color:#cfe9df;margin:6px 2px 0;transition:opacity .2s}
.chk{font-size:11.5px;color:#8a919b;margin:8px 0 0;padding:0;list-style:none}.chk li{margin:2px 0}.chk b{color:#5fd0a6}`;
const live = `<!doctype html><meta charset="utf-8"><style>${css}.grid{display:grid;grid-template-columns:repeat(2,430px);gap:20px;padding:20px}</style>
<div class="grid">${out.map((o, i) => `<div class="card"><h3>${o.d.name}</h3><div id="f${i}">${o.svgs[0]}</div><p class="cue" id="c${i}">${o.cues[0]}</p><ul class="chk">${o.checks.map(([l, ok]) => `<li><b>${ok ? '✓' : '✗'}</b> ${l}</li>`).join('')}</ul></div>`).join('')}</div>
<script>const F=${JSON.stringify(out.map(o => o.svgs))},C=${JSON.stringify(out.map(o => o.cues))};let t=0;setInterval(()=>{t++;F.forEach((fr,j)=>{const i=t%fr.length;document.getElementById('f'+j).innerHTML=fr[i];const c=document.getElementById('c'+j);if(c.textContent!==C[j][i])c.textContent=C[j][i];});},${Math.round(1000 / FPS)});</script>`;
fs.writeFileSync(`${D}/live.html`, live);

// Panel at phone width (bench), with the Side · Front toggle.
const bench = out[0];
const panel = `<!doctype html><meta charset="utf-8"><style>${css}
.sheet{background:#171a1f;border:1px solid #2a2f37;border-radius:18px 18px 0 0;margin-top:60px;min-height:780px}.sh{display:flex;align-items:center;gap:10px;padding:14px;border-bottom:1px solid #2a2f37}
.sh b{flex:1;font-size:16px}.btn{background:#20242b;border:1px solid #2a2f37;color:#e9eaec;border-radius:10px;padding:7px 12px;font:inherit;font-size:13px}
.demo{background:#12151a;border:1px solid #2a2f37;border-radius:14px;margin:12px 14px 0;overflow:hidden}.cue{margin:10px 18px 0;text-align:center}
.tog{display:flex;justify-content:center;gap:6px;margin:10px 0 2px}.tog span{font-size:12.5px;padding:4px 12px;border-radius:999px;border:1px solid #2a2f37;color:#8a919b}.tog .on{color:#0e1013;background:#5fd0a6;border-color:#5fd0a6;font-weight:600}
.seg{display:flex;background:#20242b;border-radius:10px;padding:3px;margin:18px 14px 8px}.seg span{flex:1;text-align:center;padding:7px 0;font-size:13.5px;font-weight:600;color:#8a919b;border-radius:8px}.seg .on{background:#171a1f;color:#5fd0a6}
.muted{color:#8a919b;font-size:13px;margin:6px 16px}</style><body style="background:#07080a"><div class="sheet"><div class="sh"><b>Bench Press (Dumbbell)</b><button class="btn">Close</button></div>
<div class="demo" id="f0">${bench.svgs[0]}</div><div class="tog"><span class="on">Side</span><span>Top</span></div><p class="cue" id="c0">${bench.cues[0]}</p>
<div class="seg"><span class="on">Records</span><span>History</span></div><p class="muted">Heaviest, best sets and recent sessions as today…</p></div></body>
<script>const F=${JSON.stringify(bench.svgs)},C=${JSON.stringify(bench.cues)};let t=0;setInterval(()=>{t++;const i=t%F.length;document.getElementById('f0').innerHTML=F[i];document.getElementById('c0').textContent=C[i];},${Math.round(1000 / FPS)});</script>`;
fs.writeFileSync(`${D}/panel.html`, panel);

// Stills: top, halfway down, bottom, halfway up; plus a second camera ("Front").
const pick = o => { const f = o.frames, n = f.length; const idx = [0, f.findIndex(x => x.phase === 'down' && o.d.load(x) > 0.5), f.findIndex(x => x.phase === 'bottom'), f.findIndex(x => x.phase === 'up' && o.d.load(x) < 0.5)]; return idx.map(i => f[i]); };
const alt = { 'Bench Press (Dumbbell)': { yaw: 90, pitch: 78 }, 'Romanian Deadlift (Dumbbell)': { yaw: 90, pitch: 8 } };
const altName = { 'Bench Press (Dumbbell)': 'Top view', 'Romanian Deadlift (Dumbbell)': 'Side view' };
const stills = out.map(o => { const fs4 = pick(o), ac = camera(alt[o.d.name]), af = framing(o.d, o.frames, ac); return `<div class="card"><h3>${o.d.name} <span style="color:#8a919b;font-weight:400;font-size:12.5px">· camera yaw ${o.best.yaw}°, pitch ${o.best.pitch}° (chosen by score)</span></h3>
  <div style="display:grid;grid-template-columns:repeat(5,1fr);gap:6px">${fs4.map((f, j) => `<div>${render(o.d, f, o.cam, o.fr, { arc: o.arc(f) })}<div style="font-size:11.5px;color:#8a919b;text-align:center">${['top', 'lowering', 'bottom', 'lifting'][j]}</div></div>`).join('')}
  <div>${render(o.d, fs4[2], ac, af, { arc: o.arc(fs4[2]) })}<div style="font-size:11.5px;color:#8a919b;text-align:center">bottom · ${altName[o.d.name]}</div></div></div></div>`; }).join('');

// Old (current 3D mockup) vs pilot, bottom position.
const oldOf = name => { const od = OLD.DEMOS.find(x => x.name === name), fr = OLD.framesOf(od, 2), bb = bounds(od, OLD.framesOf(od, 12)); return svg3d(od, fr.at(-1), bb); };
const cmp = out.map(o => `<div class="card"><h3>${o.d.name}</h3><div style="display:grid;grid-template-columns:1fr 1fr;gap:10px"><div>${oldOf(o.d.name)}<div style="font-size:12px;color:#8a919b;text-align:center">current mockup</div></div><div>${render(o.d, pick(o)[2], o.cam, o.fr, { arc: o.arc(pick(o)[2]) })}<div style="font-size:12px;color:#5fd0a6;text-align:center">pilot</div></div></div></div>`).join('');

const srv = http.createServer((q, r) => { const f = path.join(D, decodeURIComponent(q.url.split('?')[0])); if (!fs.existsSync(f)) { r.writeHead(404); r.end(); return; } r.writeHead(200, { 'Content-Type': 'text/html' }); fs.createReadStream(f).pipe(r); });
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${srv.address().port}/`;
const b = await chromium.launch();
fs.rmSync(`${D}/video`, { recursive: true, force: true });
const vctx = await b.newContext({ viewport: { width: 940, height: 760 }, recordVideo: { dir: `${D}/video`, size: { width: 940, height: 760 } } });
const vp = await vctx.newPage(); await vp.goto(BASE + 'live.html'); await vp.waitForTimeout(9000); await vctx.close();
fs.copyFileSync(fs.readdirSync(`${D}/video`).filter(f => f.endsWith('.webm')).map(f => `${D}/video/${f}`)[0], `${D}/pilot.webm`);
const ctx = await b.newContext({ viewport: { width: 1500, height: 700 }, deviceScaleFactor: 2 }); const p = await ctx.newPage();
await p.setContent(`<!doctype html><meta charset="utf-8"><style>${css}</style><div style="display:grid;gap:18px;padding:20px">${stills}</div>`); await p.screenshot({ path: `${D}/pilot-stills.png`, fullPage: true });
await p.setViewportSize({ width: 1100, height: 600 });
await p.setContent(`<!doctype html><meta charset="utf-8"><style>${css}</style><div style="display:grid;grid-template-columns:1fr 1fr;gap:18px;padding:20px">${cmp}</div>`); await p.screenshot({ path: `${D}/pilot-vs-current.png`, fullPage: true });
const pctx = await b.newContext({ viewport: { width: 400, height: 860 }, deviceScaleFactor: 2 }); const pp = await pctx.newPage();
await pp.goto(BASE + 'panel.html'); await pp.waitForTimeout(3050); await pp.screenshot({ path: `${D}/pilot-panel.png` });
await b.close(); srv.close(); console.log('done');
