// The small server behind the app on Cloudflare. The app's own files are served as static files (see wrangler.jsonc);
// only /api/* runs this code. Cloudflare Access stands in front of everything: only invited emails get this far.
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

// Who is signed in. Only ctx.access counts: Cloudflare fills it after checking the login. Headers and cookies can be faked.
async function emailOf(ctx) {
  try { return (await ctx.access?.getIdentity())?.email?.trim().toLowerCase() || null; } catch (e) { return null; }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method !== 'GET') return json({ error: 'not found' }, 404);
    // Opening this page while signed out shows the login first; afterwards it leads back into the app.
    if (url.pathname === '/api/login') return new Response(null, { status: 302, headers: { Location: '/#/more', 'Cache-Control': 'no-store' } });
    if (url.pathname === '/api/me') {
      const email = await emailOf(ctx);
      return email ? json({ email }) : json({ error: 'no verified login' }, 403);
    }
    return json({ error: 'not found' }, 404);
  },
};
