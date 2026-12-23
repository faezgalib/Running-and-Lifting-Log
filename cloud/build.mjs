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
console.log(`dist/: ${files.length} files`);
