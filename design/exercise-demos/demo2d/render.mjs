// Renders the demo mockups: a live page (for a short video), still frames, and the exercise panel at phone width.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
import { DEMOS, check, framesOf } from './exercises.js';
import { svgOf } from './draw.js';
import { lerp, ease, side } from './rig.js';
import { frontPose } from './exercises.js';
const D = path.dirname(new URL(import.meta.url).pathname);
const { chromium } = createRequire(import.meta.url)('playwright');
const css = `body{margin:0;background:#0e1013;color:#e9eaec;font:15px/1.45 system-ui,Roboto,sans-serif}
.grid{display:grid;grid-template-columns:repeat(4,250px);gap:18px;padding:20px}
.card{background:#171a1f;border:1px solid #2a2f37;border-radius:16px;padding:12px 14px}
.card h3{margin:0 0 6px;font-size:14.5px}.cue{font-size:12.5px;color:#8a919b;margin:2px 0}
.chk{font-size:11.5px;color:#8a919b;margin:8px 0 0;padding:0;list-style:none}.chk li{margin:2px 0}.chk b{color:#5fd0a6}
.strip{display:grid;grid-template-columns:repeat(3,1fr);gap:4px}.strip div{font-size:11px;color:#8a919b;text-align:center}`;
// Pre-computed frames (60 per rep, eased) so the page only swaps markup: no maths in the browser.
const N = 60;
const loopFrames = d => { const out = []; for (let i = 0; i < N; i++) { const t = i / N, k = t < 0.45 ? ease(t / 0.45) : t < 0.5 ? 1 : t < 0.95 ? 1 - ease((t - 0.5) / 0.45) : 0; const a = lerp(d.start, d.end, k); out.push(svgOf(d, { a, p: d.view === 'side' ? side(a, d.root, d.at) : frontPose(a, d.seated) })); } return out; };
const data = DEMOS.map(d => ({ name: d.name, frames: loopFrames(d), cues: d.cues, checks: check(d) }));
const card = (x, i) => `<div class="card"><h3>${x.name}</h3><div id="f${i}">${x.frames[0]}</div>${x.cues.map(c => `<p class="cue">${c}</p>`).join('')}
  <ul class="chk">${x.checks.map(([l, ok]) => `<li><b>${ok ? '✓' : '✗'}</b> ${l}</li>`).join('')}</ul></div>`;
const live = `<!doctype html><meta charset="utf-8"><style>${css}</style><div class="grid">${data.map(card).join('')}</div>
<script>const F=${JSON.stringify(data.map(x => x.frames))};let i=0;setInterval(()=>{i=(i+1)%${N};F.forEach((fr,j)=>document.getElementById('f'+j).innerHTML=fr[i]);},40);</script>`;
fs.writeFileSync(`${D}/live.html`, live);
// Still frames: start, middle, end.
const stills = DEMOS.map((d, i) => { const fr = framesOf(d, 2); return `<div class="card"><h3>${d.name}</h3><div class="strip">${fr.map((f, j) => `<div>${svgOf(d, f)}${['start', 'middle', 'end'][j]}</div>`).join('')}</div></div>`; }).join('');
// The exercise panel at phone width, with the demo on top.
const panel = (x, i) => `<!doctype html><meta charset="utf-8"><style>${css}
.sheet{background:#171a1f;border:1px solid #2a2f37;border-radius:18px 18px 0 0;margin-top:70px;min-height:760px}.sh{display:flex;align-items:center;gap:10px;padding:14px;border-bottom:1px solid #2a2f37}
.sh b{flex:1;font-size:16px}.btn{background:#20242b;border:1px solid #2a2f37;color:#e9eaec;border-radius:10px;padding:7px 12px;font:inherit;font-size:13px}
.demo{background:#12151a;border:1px solid #2a2f37;border-radius:14px;margin:12px 14px 6px;padding:6px 18px 2px}.cues{margin:8px 16px 0;padding-left:18px;color:#c9ced5;font-size:13.5px}
.seg{display:flex;background:#20242b;border-radius:10px;padding:3px;margin:16px 14px 8px}.seg span{flex:1;text-align:center;padding:7px 0;font-size:13.5px;font-weight:600;color:#8a919b;border-radius:8px}.seg .on{background:#171a1f;color:#5fd0a6}
.muted{color:#8a919b;font-size:13px;margin:6px 16px}</style><body style="background:#07080a"><div class="sheet"><div class="sh"><b>${x.name}</b><button class="btn">Close</button></div>
<div class="demo" id="f0">${x.frames[0]}</div><ul class="cues">${x.cues.map(c => `<li>${c}</li>`).join('')}</ul>
<div class="seg"><span class="on">Records</span><span>History</span></div><p class="muted">Heaviest, best sets and recent sessions as today…</p></div></body>
<script>const F=${JSON.stringify(x.frames)};let i=0;setInterval(()=>{i=(i+1)%${N};document.getElementById('f0').innerHTML=F[i];},40);</script>`;
data.forEach((x, i) => fs.writeFileSync(`${D}/panel${i}.html`, panel(x, i)));

const srv = http.createServer((q, r) => { const f = path.join(D, decodeURIComponent(q.url.split('?')[0])); if (!fs.existsSync(f)) { r.writeHead(404); r.end(); return; } r.writeHead(200, { 'Content-Type': 'text/html' }); fs.createReadStream(f).pipe(r); });
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${srv.address().port}/`;
const b = await chromium.launch();
// 1. Video of all four looping (about 5 s = 2 reps).
const vctx = await b.newContext({ viewport: { width: 1110, height: 620 }, recordVideo: { dir: `${D}/video`, size: { width: 1110, height: 620 } } });
const vp = await vctx.newPage(); await vp.goto(BASE + 'live.html'); await vp.waitForTimeout(5200);
await vctx.close(); const vid = fs.readdirSync(`${D}/video`).filter(f => f.endsWith('.webm')).map(f => `${D}/video/${f}`).sort((a, c) => fs.statSync(c).mtimeMs - fs.statSync(a).mtimeMs)[0];
fs.copyFileSync(vid, `${D}/demos.webm`);
// 2. Stills and panels.
const ctx = await b.newContext({ viewport: { width: 1110, height: 700 }, deviceScaleFactor: 2 }); const p = await ctx.newPage();
await p.setContent(`<!doctype html><meta charset="utf-8"><style>${css}.grid{grid-template-columns:repeat(2,520px)}</style><div class="grid">${stills}</div>`);
await p.screenshot({ path: `${D}/stills.png`, fullPage: true });
const pctx = await b.newContext({ viewport: { width: 400, height: 860 }, deviceScaleFactor: 2 }); const pp = await pctx.newPage();
await pp.goto(BASE + 'panel0.html'); await pp.waitForTimeout(900); await pp.screenshot({ path: `${D}/panel-rdl.png` });
await b.close(); srv.close();
console.log('ok', vid);
