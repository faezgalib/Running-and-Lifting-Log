// Copies only the app itself to dist/ for Cloudflare. The list comes from sw.js, so there is one list to keep.
// Tests, SPEC.md and design/ are never part of the site.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'dist');
const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const list = [...sw.slice(sw.indexOf('const FILES'), sw.indexOf('];')).matchAll(/'([^']+)'/g)].map(m => m[1]);
const files = ['index.html', 'sw.js', 'fonts/OFL.txt', 'js/BODY-LICENSE.txt', ...list.filter(f => f !== './')];

fs.rmSync(OUT, { recursive: true, force: true });
for (const f of files) {
  fs.mkdirSync(path.dirname(path.join(OUT, f)), { recursive: true });
  fs.copyFileSync(path.join(ROOT, f), path.join(OUT, f));
}
// The mark that switches the login on. Only Cloudflare gets it, so the app on GitHub Pages stays without a login.
const page = path.join(OUT, 'index.html'), html = fs.readFileSync(page, 'utf8');
if (!html.includes('<html lang="en">')) throw new Error('index.html: <html lang="en"> not found, the login would be missing');
fs.writeFileSync(page, html.replace('<html lang="en">', '<html lang="en" data-cloud>'));
// Extra protection on Cloudflare: the same rules as in index.html, and no other site can show the app inside its own page.
const csp = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
fs.writeFileSync(path.join(OUT, '_headers'), `/*
  Content-Security-Policy: ${csp}; frame-ancestors 'none'
  X-Frame-Options: DENY
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  X-Robots-Tag: noindex
`);
console.log(`dist/: ${files.length} files`);
