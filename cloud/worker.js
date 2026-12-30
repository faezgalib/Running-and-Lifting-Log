// The small server behind the app on Cloudflare. The app's own files are static (see wrangler.jsonc); only /api/* runs this code.
// Login: the person signs in at Google, Google sends them back with a one-time code, and this server trades that code for
// their checked email address. Only invited emails get in. No Google script ever runs inside the app.
// Secrets, set in the Cloudflare dashboard and never in this repo: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, OWNER_EMAIL.

const SCHEMA = [
  // Who may sign in. "sub" is Google's fixed number for an account: the first account that uses an invitation keeps it.
  'CREATE TABLE IF NOT EXISTS invites (key TEXT PRIMARY KEY, email TEXT NOT NULL, sub TEXT, created INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, sub TEXT NOT NULL UNIQUE, email TEXT NOT NULL, created INTEGER NOT NULL)',
  // One row per signed-in phone. Only a fingerprint (hash) of its login key is kept, so this table cannot be used to sign in.
  'CREATE TABLE IF NOT EXISTS devices (hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, seen INTEGER NOT NULL, expires INTEGER NOT NULL)',
  // The training of each account. "rev" counts up with every save, so a phone asks only for what is newer than it has seen.
  // "removed": when the owner removed this person; everything is deleted 30 days later (see scheduled).
  'CREATE TABLE IF NOT EXISTS store (user_id TEXT PRIMARY KEY, rev INTEGER NOT NULL, removed INTEGER)',
  'CREATE TABLE IF NOT EXISTS records (user_id TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, rev INTEGER NOT NULL, t INTEGER NOT NULL, size INTEGER NOT NULL, day TEXT, data TEXT, PRIMARY KEY (user_id, kind, id)) WITHOUT ROWID',
  'CREATE INDEX IF NOT EXISTS records_rev ON records (user_id, rev, kind, id, size)',
  'CREATE INDEX IF NOT EXISTS invites_sub ON invites (sub)',
  'CREATE INDEX IF NOT EXISTS devices_user ON devices (user_id)',
];
const DAY = 86400000, LOGIN_DAYS = 180, MAX_PHONES = 10, MAX_PEOPLE = 50, KEEP_DAYS = 30;
const KINDS = ['exercises', 'sessions', 'runs', 'races', 'bodyweight', 'photos', 'activities', 'meta'];
const MAX_BODY = 1900000, MAX_BATCH = 500, MAX_RECORDS = 40000, MAX_STORE = 60000000, PAGE = 250000; // one save, one person, one answer
const KEY = '__Host-lrj', TRIP = '__Host-lrj-trip'; // __Host-: only this exact address can set or read them, over https

const HEAD = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' };
const json = (body, status = 200, cookie) => new Response(JSON.stringify(body), { status, headers: { ...HEAD, 'Content-Type': 'application/json', ...(cookie ? { 'Set-Cookie': cookie } : {}) } });
function redirect(to, ...cookies) {
  const h = new Headers({ ...HEAD, Location: to });
  for (const c of cookies) h.append('Set-Cookie', c);
  return new Response(null, { status: 302, headers: h });
}
const setCookie = (name, value, seconds) => `${name}=${value}; Path=/; Max-Age=${seconds}; Secure; HttpOnly; SameSite=Lax`;
const getCookie = (request, name) => (request.headers.get('Cookie') || '').split(/;\s*/).find(c => c.startsWith(name + '='))?.slice(name.length + 1) || '';

const b64 = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const secret = () => b64(crypto.getRandomValues(new Uint8Array(32)));
const sha256 = async text => b64(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));
const isSecret = s => /^[\w-]{43}$/.test(s);

const cleanEmail = v => String(v ?? '').trim().toLowerCase();
const isEmail = v => v.length <= 254 && /^[^\s@<>"',;:\\()[\]]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(v);
// Gmail ignores dots and anything after "+", so an invitation typed without the dot still finds its owner.
function emailKey(v) {
  const [name, host] = cleanEmail(v).split('@');
  return host === 'gmail.com' || host === 'googlemail.com' ? `${name.split('+')[0].replace(/\./g, '')}@gmail.com` : `${name}@${host}`;
}

const ready = new WeakSet();
async function database(env) {
  if (!ready.has(env.DB)) { await env.DB.batch(SCHEMA.map(s => env.DB.prepare(s))); ready.add(env.DB); }
  return env.DB;
}
const isSetUp = env => !!(env.DB && env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && isEmail(cleanEmail(env.OWNER_EMAIL)));

// Who is asking? Always read from the login key, never from anything the request says about itself.
// The invitation is checked here too, on every request, so removing a person works at once.
async function whoIs(request, env) {
  const key = getCookie(request, KEY);
  if (!isSecret(key)) return null;
  const db = await database(env), hash = await sha256(key), now = Date.now();
  const row = await db.prepare('SELECT d.seen, u.id, u.sub, u.email FROM devices d JOIN users u ON u.id = d.user_id WHERE d.hash = ? AND d.expires > ? AND EXISTS (SELECT 1 FROM invites i WHERE i.sub = u.sub)').bind(hash, now).first();
  if (!row) return null;
  return { key, hash, seen: row.seen, id: row.id, sub: row.sub, email: row.email, owner: emailKey(row.email) === emailKey(env.OWNER_EMAIL) };
}

// ---------- signing in ----------
async function login(url, env) {
  if (!isSetUp(env)) return redirect('/#/login/setup');
  const state = secret(), nonce = secret(), verifier = secret();
  const to = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  to.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: `${url.origin}/api/callback`, response_type: 'code', scope: 'openid email',
    state, nonce, code_challenge: await sha256(verifier), code_challenge_method: 'S256', prompt: 'select_account',
  });
  return redirect(to.href, setCookie(TRIP, `${state}.${nonce}.${verifier}`, 600));
}

async function callback(request, url, env) {
  const end = setCookie(TRIP, '', 0), fail = why => redirect(`/#/login/${why}`, end);
  if (!isSetUp(env)) return fail('setup');
  // The answer must belong to a login started on this same phone in the last 10 minutes.
  const [state, nonce, verifier] = getCookie(request, TRIP).split('.');
  if (!isSecret(state || '') || !isSecret(nonce || '') || !isSecret(verifier || '') || url.searchParams.get('state') !== state) return fail('failed');
  if (url.searchParams.get('error')) return fail(url.searchParams.get('error') === 'access_denied' ? 'cancelled' : 'failed');
  const code = url.searchParams.get('code');
  if (!code || code.length > 2048) return fail('failed');
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: `${url.origin}/api/callback`, grant_type: 'authorization_code', code_verifier: verifier }),
  });
  if (!r.ok) return fail('failed');
  const who = readIdToken((await r.json()).id_token, env, nonce);
  if (!who) return fail('failed');

  const db = await database(env), now = Date.now(), key = emailKey(who.email);
  if (key === emailKey(env.OWNER_EMAIL)) await db.prepare('INSERT OR IGNORE INTO invites (key, email, created) VALUES (?, ?, ?)').bind(key, who.email, now).run();
  // The invitation is taken by the first Google account that uses it. Another account with the same address is refused.
  const took = await db.prepare('UPDATE invites SET sub = ? WHERE key = ? AND (sub IS NULL OR sub = ?)').bind(who.sub, key, who.sub).run();
  if (took.meta.changes !== 1) return fail('not-invited');
  const user = await db.prepare('INSERT INTO users (id, sub, email, created) VALUES (?, ?, ?, ?) ON CONFLICT (sub) DO UPDATE SET email = excluded.email RETURNING id').bind(crypto.randomUUID(), who.sub, who.email, now).first();
  const token = secret(), old = getCookie(request, KEY);
  await db.batch([
    db.prepare('DELETE FROM devices WHERE expires <= ? OR hash = ?').bind(now, await sha256(old)),
    db.prepare('UPDATE store SET removed = NULL WHERE user_id = ?').bind(user.id), // invited again within 30 days: the training is still there
    db.prepare('INSERT INTO devices (hash, user_id, seen, expires) VALUES (?, ?, ?, ?)').bind(await sha256(token), user.id, now, now + LOGIN_DAYS * DAY),
    db.prepare('DELETE FROM devices WHERE user_id = ? AND hash NOT IN (SELECT hash FROM devices WHERE user_id = ? ORDER BY seen DESC, rowid DESC LIMIT ?)').bind(user.id, user.id, MAX_PHONES),
  ]);
  return redirect('/', end, setCookie(KEY, token, LOGIN_DAYS * 86400));
}

// The token comes straight from Google over https, so Google's rules allow reading it without checking its signature.
// Everything else is checked: made by Google, for this app, for this login, still valid, with a verified email.
function readIdToken(token, env, nonce) {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const t = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part), c => c.charCodeAt(0))));
    const ok = ['https://accounts.google.com', 'accounts.google.com'].includes(t.iss) && t.aud === env.GOOGLE_CLIENT_ID
      && t.exp * 1000 > Date.now() && t.nonce === nonce && t.email_verified === true && typeof t.sub === 'string' && t.sub && isEmail(cleanEmail(t.email));
    return ok ? { sub: t.sub, email: cleanEmail(t.email) } : null;
  } catch (e) { return null; }
}

// ---------- the app's questions ----------
async function me(request, env) {
  const who = await whoIs(request, env);
  if (!who) return json({ error: 'signed out' }, 401);
  let renewed; // used at least once every 6 months, a login never ends
  if (Date.now() - who.seen > DAY / 24) { // once an hour, so "last used" in People is right
    await env.DB.prepare('UPDATE devices SET seen = ?, expires = ? WHERE hash = ?').bind(Date.now(), Date.now() + LOGIN_DAYS * DAY, who.hash).run();
    renewed = setCookie(KEY, who.key, LOGIN_DAYS * 86400);
  }
  return json({ id: who.id, email: who.email, owner: who.owner }, 200, renewed);
}

async function logout(request, env) {
  const key = getCookie(request, KEY);
  if (isSecret(key)) await (await database(env)).prepare('DELETE FROM devices WHERE hash = ?').bind(await sha256(key)).run();
  return json({ ok: true }, 200, setCookie(KEY, '', 0));
}

// ---------- the training ----------
// Everything here belongs to the person who is signed in: the account always comes from the login key, never from the request.
// A phone keeps its own full copy; the last change that arrives wins. Deleted things stay as an empty row, so other phones hear of it.
const isWord = v => typeof v === 'string' && /^[\w.:-]{1,80}$/.test(v);

// What is newer than "after" (rev.kind.id), in pages. "rev" is where the account is now.
async function pull(request, url, env) {
  const who = await whoIs(request, env);
  if (!who) return json({ error: 'signed out' }, 401);
  if (url.searchParams.get('as') !== who.id) return json({ error: 'another account' }, 409); // the phone belongs to someone else
  const [, rev, kind, id] = (url.searchParams.get('after') || '0..').match(/^(\d{1,15})\.([a-z]{0,12}|~)\.([\w.:-]{0,80})$/) || [];
  if (rev == null) return json({ error: 'after' }, 400);
  const db = env.DB, from = [who.id, +rev, kind, id];
  const [at, keys] = await db.batch([
    db.prepare('SELECT rev FROM store WHERE user_id = ?').bind(who.id),
    db.prepare('SELECT rev, kind, id, size FROM records WHERE user_id = ? AND (rev, kind, id) > (?, ?, ?) ORDER BY rev, kind, id LIMIT 501').bind(...from),
  ]);
  const list = keys.results;
  let n = 0, size = 0;
  while (n < list.length && n < 500 && (n === 0 || size + list[n].size <= PAGE)) size += list[n++].size;
  const out = { id: who.id, rev: at.results[0]?.rev || 0, more: n < list.length, records: [] };
  if (n) {
    const last = list[n - 1];
    const { results } = await db.prepare('SELECT rev, kind AS k, id, t, data AS d FROM records WHERE user_id = ? AND (rev, kind, id) > (?, ?, ?) AND (rev, kind, id) <= (?, ?, ?) ORDER BY rev, kind, id').bind(...from, last.rev, last.kind, last.id).all();
    out.records = results.map(({ k, id: r, t, d }) => ({ k, id: r, t, d }));
    out.next = `${last.rev}.${last.kind}.${last.id}`;
  }
  // The first question of a new phone: how much is coming back?
  if (rev === '0' && !kind) {
    const { results } = await db.prepare('SELECT kind, COUNT(*) AS n, COUNT(data) AS live FROM records WHERE user_id = ? GROUP BY kind').bind(who.id).all();
    const live = kind => results.find(r => r.kind === kind)?.live || 0;
    out.has = { sessions: live('sessions'), runs: live('runs'), total: results.reduce((a, r) => a + r.n, 0) };
  }
  return json(out);
}

// Saves up to 500 changes in one go: all of them, or none. d = the record as text, or null when it was deleted.
async function push(request, url, env) {
  const who = await whoIs(request, env);
  if (!who) return json({ error: 'signed out' }, 401);
  if (url.searchParams.get('as') !== who.id) return json({ error: 'another account' }, 409);
  if (+request.headers.get('Content-Length') > MAX_BODY) return json({ error: 'too big' }, 413);
  const text = await request.text();
  if (text.length > MAX_BODY) return json({ error: 'too big' }, 413);
  const rows = readChanges(text);
  if (!rows) return json({ error: 'changes' }, 400);
  const change = JSON.stringify(rows);
  if (new TextEncoder().encode(change).length > MAX_BODY) return json({ error: 'too big' }, 413);
  const db = env.DB;
  const used = await db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS size FROM records WHERE user_id = ?').bind(who.id).first();
  if (used.n + rows.length > MAX_RECORDS || used.size + text.length > MAX_STORE) return json({ error: 'full' }, 413);
  const done = await db.batch([
    db.prepare('INSERT OR IGNORE INTO store (user_id, rev) VALUES (?, 0)').bind(who.id),
    db.prepare('UPDATE store SET rev = rev + 1 WHERE user_id = ?').bind(who.id),
    db.prepare(`INSERT INTO records (user_id, kind, id, rev, t, size, day, data)
      SELECT ?1, j.value ->> 'k', j.value ->> 'id', (SELECT rev FROM store WHERE user_id = ?1), j.value ->> 't', j.value ->> 'size', j.value ->> 'day', j.value ->> 'd' FROM json_each(?2) AS j WHERE true
      ON CONFLICT (user_id, kind, id) DO UPDATE SET rev = excluded.rev, t = excluded.t, size = excluded.size, day = excluded.day, data = excluded.data`).bind(who.id, change),
    db.prepare('SELECT rev FROM store WHERE user_id = ?').bind(who.id),
  ]);
  return json({ id: who.id, rev: done[3].results[0].rev });
}
function readChanges(text) {
  try {
    const list = JSON.parse(text).records;
    if (!Array.isArray(list) || !list.length || list.length > MAX_BATCH) return null;
    return list.map(({ k, id, t, d }) => {
      if (!KINDS.includes(k) || !isWord(id) || !Number.isSafeInteger(t) || t < 0 || (d !== null && typeof d !== 'string')) throw new Error('change');
      let day = null;
      if (d !== null) {
        const o = JSON.parse(d);
        if (!o || o.id !== id) throw new Error('change');
        if (['sessions', 'runs', 'activities'].includes(k)) day = String(o.start || o.date || '').slice(0, 10);
      }
      return { k, id, t: Math.min(t, Date.now()), d, day, size: d === null ? 0 : d.length };
    });
  } catch (e) { return null; }
}

// Once a day: the training of people who were removed more than 30 days ago is deleted for good.
async function clean(env) {
  const db = await database(env), old = Date.now() - KEEP_DAYS * DAY, gone = 'SELECT user_id FROM store WHERE removed < ? OR user_id NOT IN (SELECT id FROM users)';
  await db.batch([
    db.prepare(`DELETE FROM records WHERE user_id IN (${gone})`).bind(old),
    db.prepare('DELETE FROM users WHERE id IN (SELECT user_id FROM store WHERE removed < ?)').bind(old),
    db.prepare(`DELETE FROM store WHERE user_id IN (${gone})`).bind(old),
  ]);
}

// Only the owner may see, add or remove people. This check is the lock; hiding the page in the app is only tidiness.
async function people(request, url, env) {
  const who = await whoIs(request, env);
  if (!who) return json({ error: 'signed out' }, 401);
  if (!who.owner) return json({ error: 'only the owner' }, 403);
  const db = env.DB;
  if (request.method !== 'GET') {
    const text = await request.text();
    let email = '';
    try { if (text.length < 1000) email = cleanEmail(JSON.parse(text).email); } catch (e) { /* refused below */ }
    if (!isEmail(email)) return json({ error: 'email' }, 400);
    const key = emailKey(email);
    if (request.method === 'POST') {
      const { n } = await db.prepare('SELECT COUNT(*) AS n FROM invites WHERE key <> ?').bind(key).first();
      if (n >= MAX_PEOPLE) return json({ error: 'full' }, 400);
      await db.prepare('INSERT OR IGNORE INTO invites (key, email, created) VALUES (?, ?, ?)').bind(key, email, Date.now()).run();
    } else {
      const { sub } = await db.prepare('SELECT sub FROM invites WHERE key = ?').bind(key).first() || {};
      if (key === emailKey(env.OWNER_EMAIL) || (sub && sub === who.sub)) return json({ error: 'owner' }, 400);
      await db.batch([
        db.prepare('DELETE FROM devices WHERE user_id IN (SELECT id FROM users WHERE sub = ?)').bind(sub ?? null),
        // Their training is kept for 30 days, in case this was a mistake. Without training, nothing is kept.
        db.prepare('UPDATE store SET removed = ? WHERE user_id IN (SELECT id FROM users WHERE sub = ?)').bind(Date.now(), sub ?? null),
        db.prepare('DELETE FROM users WHERE sub = ? AND id NOT IN (SELECT user_id FROM store)').bind(sub ?? null),
        db.prepare('DELETE FROM invites WHERE key = ? OR sub = ?').bind(key, sub ?? null),
      ]);
    }
  }
  // How the app is used: when last, and how many sessions and runs this month. Never what is in them.
  const month = /^\d{4}-\d\d$/.test(url.searchParams.get('month')) ? url.searchParams.get('month') : new Date().toISOString().slice(0, 7);
  const [list, seen, logged] = await db.batch([
    db.prepare('SELECT i.key, i.email, i.sub, u.id FROM invites i LEFT JOIN users u ON u.sub = i.sub ORDER BY i.created, i.email'),
    db.prepare('SELECT user_id, MAX(seen) AS seen FROM devices GROUP BY user_id'),
    db.prepare("SELECT user_id, kind, COUNT(*) AS n FROM records WHERE kind IN ('sessions', 'runs') AND data IS NOT NULL AND day >= ? AND day <= ? GROUP BY user_id, kind").bind(`${month}-01`, `${month}-31`),
  ]);
  const count = (id, kind) => logged.results.find(r => r.user_id === id && r.kind === kind)?.n || 0;
  return json({ people: list.results.map(p => ({ email: p.email, joined: !!p.sub, owner: p.key === emailKey(env.OWNER_EMAIL),
    ...(p.id ? { seen: seen.results.find(r => r.user_id === p.id)?.seen || null, sessions: count(p.id, 'sessions'), runs: count(p.id, 'runs') } : {}) })) });
}

const ROUTES = {
  'GET /api/login': (request, url, env) => login(url, env),
  'GET /api/callback': callback,
  'GET /api/me': (request, url, env) => me(request, env),
  'POST /api/logout': (request, url, env) => logout(request, env),
  'GET /api/people': people,
  'POST /api/people': people,
  'DELETE /api/people': people,
  'GET /api/sync': pull,
  'POST /api/sync': push,
};

export default {
  scheduled: (event, env) => clean(env),
  async fetch(request, env) {
    const url = new URL(request.url), run = ROUTES[`${request.method} ${url.pathname}`];
    if (!run) return json({ error: 'not found' }, 404);
    // A change must come from the app itself. A browser always says which site a change comes from.
    if (request.method !== 'GET' && request.headers.get('Origin') !== url.origin) return json({ error: 'wrong origin' }, 403);
    const page = url.pathname === '/api/login' || url.pathname === '/api/callback';
    try {
      if (!page && !isSetUp(env)) return json({ error: 'not set up' }, 503);
      return await run(request, url, env);
    } catch (e) {
      console.error(url.pathname, e?.message); // never the address with its code, a cookie or an email
      return page ? redirect('/#/login/failed', setCookie(TRIP, '', 0)) : json({ error: 'server' }, 500);
    }
  },
};
