# Cloudflare set-up

Done once, in the Cloudflare dashboard. Menu names can change; the settings are what matters.

## 1. Connect the repo
1. **Workers & Pages** → create → import a repository from GitHub. Give Cloudflare access to **this repository only**.
2. Project name `lift-run-journey` (must match `wrangler.jsonc`), branch `main`.
3. Build command: empty. Deploy command: `npx wrangler deploy` (it uses the version locked in `package.json`). Switch builds for other branches **off**: only `main` is protected.
4. Deploy. The app opens at `https://lift-run-journey.<account name>.workers.dev`. The account name can be chosen, and people will see it.

The first deploy also makes the database (D1, name `lift-run-journey`); later deploys find it by that name. If a deploy says it may not create it: **Storage & databases** → **D1** → create one with exactly that name, then deploy again.

## 2. Sign in with Google
At https://console.cloud.google.com, with the owner's Google account. If it asks for a card, stop: this needs none.
1. New project, for example `lift-run-journey`.
2. **Google Auth Platform** → get started: app name, support email, audience **External**. Add no logo and no extra permissions (scopes): the app asks only for the email address.
3. **Clients** → create → **Web application** → authorized redirect URI: `https://lift-run-journey.<account name>.workers.dev/api/callback`, exactly like that.
4. Leave the status on **Testing**. **Publish app** now asks for a home page and privacy policy on an own domain, which comes later. Google exempts apps that ask only for the email address: no list of test users, no warning, no 7-day limit. If Google still refuses someone, add their address in **Audience** → **Test users**.

## 3. Three secrets
Cloudflare → **Workers & Pages** → `lift-run-journey` → **Settings** → **Runtime variables and secrets** (Production) → **Add variable**, type **Secret**, then **Deploy**. **Not** the variables under **Build**: those exist only while the app is being deployed, and the login would keep saying it is not ready.
- `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`: from step 2.3.
- `OWNER_EMAIL`: the Google account that may add and remove people.

Never put them in the repo, a chat or an email. Until all three are there, the login says it is not ready and nobody gets in.

## 4. Check
- Sign in with the owner's account: More shows **People**.
- A Google account that is not on the list is refused.
- On Android and iPhone: add the app to the home screen, sign in **from there**, close it, open it in airplane mode.
- Only then remove the old Cloudflare Access lock (Worker → **Security**), if it was on. From then on anyone can load the app's empty files, as on GitHub; everything about people is behind `api/`.

## If something went wrong with the data
Every phone holds a full copy. The database itself can be put back to any minute of the last 7 days: D1 → `lift-run-journey` → **Time Travel**.

## Who controls the app
Whoever holds the GitHub account or the Cloudflare account controls the app; whoever holds the owner's Google account decides who may sign in. Check these now and then:
- Two-step login on both accounts and on the owner's Google account; recovery codes kept somewhere other than the phone.
- GitHub repo → Settings → Collaborators: nobody else. GitHub → Settings → Applications: only apps you know; Cloudflare may see this repository only.
- GitHub → Settings → Emails: keep the email address private, on.
- Cloudflare → Manage account → Members: only the owner.
- A change is live only after the owner merges a pull request into `main`.

## Invite or remove someone
In the app: **More → People**. Adding someone sends no email; send them the link yourself.
Removing someone ends their login on every phone at once and deletes their address. Their training in the account is deleted after 30 days; invite them again before that and it is still there. The app already on their phone keeps working with their own data.

If the owner is ever locked out (for example a new Google account with the same address): D1 → `lift-run-journey` → console → `UPDATE invites SET sub = NULL`, then sign in again.
