// The login and the questions to the app's own server, only on Cloudflare. cloud/build.mjs writes data-cloud into index.html there;
// on GitHub Pages nothing here runs. js/sync.js decides what is sent and when.
export const CLOUD = typeof document !== 'undefined' && 'cloud' in document.documentElement.dataset;

// Who uses this phone: { id, email, owner, out }. Kept on the phone so the app opens without internet. It is not a key:
// the real login is a cookie the app cannot read, and the server checks it every time.
const STORE = 'lrj-account';
export function getAccount() { try { return JSON.parse(localStorage.getItem(STORE)); } catch (e) { return null; } }
export function setAccount(a) { try { localStorage.setItem(STORE, JSON.stringify(a)); } catch (e) { /* no storage: asks again next time */ } }

async function call(path, method = 'GET', body, seconds = 10) {
  const r = await fetch(`api/${path}`, { method, cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(seconds * 1000), ...(body ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}) });
  return { status: r.status, gate: r.type === 'opaqueredirect', data: r.ok ? await r.json() : (await r.json().catch(() => ({}))) };
}
// → { state: 'in', id, email, owner } | { state: 'out' } | { state: 'unknown' } (no internet or the server is down: nothing changes)
export async function checkLogin() {
  try {
    const r = await call('me');
    if (r.status === 200 && r.data.id) return { state: 'in', id: r.data.id, email: r.data.email, owner: !!r.data.owner };
    return { state: r.status === 401 || r.gate ? 'out' : 'unknown' };
  } catch (e) { return { state: 'unknown' }; }
}
export const signOut = async () => { try { return (await call('logout', 'POST')).status === 200; } catch (e) { return false; } };
// The training. "as" names the account this phone belongs to: if the login is of another account, the server refuses.
// → { ok, ...answer }, or { ended } (sign in again), { refused }, { full }; {} = no internet or the server is down.
async function training(path, method, body) {
  try {
    const r = await call(path, method, body, 60);
    return r.status === 200 ? { ok: true, ...r.data } : { ended: r.gate || r.status === 401 || r.status === 409, refused: r.status === 400, full: r.status === 413 };
  } catch (e) { return {}; }
}
export const pull = (as, after) => training(`sync?as=${encodeURIComponent(as)}&after=${encodeURIComponent(after)}`);
export const push = (as, records) => training(`sync?as=${encodeURIComponent(as)}`, 'POST', { records });
// → { people } or { error }
export async function people(month, method = 'GET', email) {
  try {
    const r = await call(`people?month=${month}`, method, email != null ? { email } : undefined);
    return r.status === 200 ? { people: r.data.people } : { error: r.data.error || 'server' };
  } catch (e) { return { error: 'offline' }; }
}
// The same person? The id decides; the email is the fallback in case the server's database was ever rebuilt.
export const samePerson = (a, b) => a.id === b.id || a.email === b.email;
