# Cloudflare set-up

Done once, in the Cloudflare dashboard. Menu names can change; the settings are what matters.

## 1. Connect the repo
1. **Workers & Pages** → create → import a repository from GitHub. Give Cloudflare access to **this repository only**.
2. Project name `lift-run-journey` (must match `wrangler.jsonc`), branch `main`.
3. Build command: empty. Deploy command: `npx wrangler deploy`. Switch builds for other branches off.
4. Deploy. The app opens at `https://lift-run-journey.<account name>.workers.dev`. The account name can be chosen, and people will see it.

## 2. Login by email code
1. **Zero Trust**: switch it on, Free plan (up to 50 people).
2. Zero Trust → **Integrations** → **Identity providers** → add **One-time PIN**.
3. Zero Trust → **Access controls** → **Access settings**: global session duration **1 month**.
4. **Workers & Pages** → `lift-run-journey` → **Access** → **Protect this Worker behind Access** → **All traffic**.
5. Edit that application in Zero Trust: session duration **1 month**, one policy **Allow** → include **Emails** → the invited addresses. Remove any other policy. Login method: One-time PIN only.

## 3. Check
- A private window shows the login, not the app. An address that was not invited gets no code.
- After signing in, `/api/me` shows your own email.

## Invite or remove someone
Add or remove the address in the policy from step 2.5. Cloudflare sends no invitation; send the link yourself.
Removing someone stops updates and sign-in. The app already on their phone keeps working with their own data.
