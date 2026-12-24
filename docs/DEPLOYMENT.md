# Deployment guide

VoteArena deploys to Firebase: Hosting (static site), Cloud Functions v2, Firestore rules/indexes and
Storage rules. Complete [SETUP.md](SETUP.md) first. For a first test deployment from Windows, follow
[DEPLOY_TEST_WINDOWS.md](DEPLOY_TEST_WINDOWS.md).

## Pre-flight

```bash
npm ci
npm test            # unit + rules + integration on the emulators — must be green
npm run test:e2e    # browser tests
```

Check that `.env` and `functions/.env` are filled in for the target project and that neither is
committed (`git status` must not list them).

On Windows PowerShell, type `npm.cmd` and `firebase.cmd` instead of `npm` and `firebase` if scripts are
blocked, or use Command Prompt.

### Production checklist

- [ ] Blaze plan; Firestore and Storage created in the same region as `FUNCTIONS_REGION`.
- [ ] Authentication: Email/Password and Anonymous enabled; Identity Platform upgrade with TOTP MFA
      enabled ([SETUP.md](SETUP.md)).
- [ ] `functions/.env`: a long random `HASH_SALT`, `ENFORCE_APP_CHECK=true`, the real `ADMIN_LOGIN_URL`,
      `TRUSTED_PROXY_HOPS=1` unless you add a load balancer.
- [ ] `.env`: all `VA_FIREBASE_*` values including `VA_FIREBASE_STORAGE_BUCKET` and
      `VA_APP_CHECK_SITE_KEY` (the build refuses to run without the required ones).
- [ ] App Check registered for the web app with reCAPTCHA Enterprise.
- [ ] A platform bank account created and selected in Settings before publishing any competition.
- [ ] Backups scheduled ([BACKUP.md](BACKUP.md)).
- [ ] After deploying, the per-IP rate limit verified (below).

## Deploy

```bash
firebase use prod
# 1. Security first: rules and indexes (indexes can take minutes to build)
firebase deploy --only firestore:rules,firestore:indexes,storage
# 2. Backend
firebase deploy --only functions
# 3. Frontend (runs `npm run build` via the hosting predeploy hook)
firebase deploy --only hosting
```

Deploy rules **before** functions and hosting so new code never runs against older, looser rules.

## After the first deploy

1. Create the first Super Administrator — see [ADMIN_GUIDE.md](ADMIN_GUIDE.md).
2. Sign in at `https://<your-domain>/admin/login`, enrol an authenticator app when prompted, sign in
   again.
3. In **App Check → APIs**, review metrics, then enforce for Firestore, Storage and Authentication.
4. Configure backups — see [BACKUP.md](BACKUP.md).

## Verify the per-IP rate limit

Public callables are limited per session and per client IP. The IP is read from the `X-Forwarded-For`
header counting `TRUSTED_PROXY_HOPS` entries from the right, because Google's front end appends the
address it saw to whatever the client sent. This was verified with unit tests only; confirm it once on a
staging project (App Check enforcement temporarily off, `ENFORCE_APP_CHECK=false`), for example in Git
Bash or a Linux/macOS shell:

```bash
KEY=<web API key>; PROJECT=<project id>; REGION=europe-west1
TOKEN=$(curl -s "https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=$KEY" \
  -H 'Content-Type: application/json' -d '{"returnSecureToken":true}' | sed -E 's/.*"idToken": *"([^"]+)".*/\1/')
for i in 1 2 3 4 5; do
  curl -s "https://$REGION-$PROJECT.cloudfunctions.net/votingLookupStatus" \
    -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
    -H "X-Forwarded-For: 203.0.113.$i" -d '{"data":{"reference":"VA-AAAA-AAAA","phone":"08030000000"}}'; echo
done
```

Then open Firestore → `rate_limits` and filter `action == vote-lookup:ip`.

- **Pass:** one new document with `count` 5 (the spoofed addresses were ignored).
- **Fail, five documents with `count` 1:** the spoofed value is being used, so the front end is not
  appending as expected. Do not go live; investigate before relying on the per-IP limit.
- Repeat the loop from a second network (e.g. a phone hotspot). It must create a **separate** document.
  If it increments the same one, every visitor shares one bucket (too many hops, or a proxy in front):
  lower `TRUSTED_PROXY_HOPS` or remove the proxy.

Turn `ENFORCE_APP_CHECK` back on afterwards, redeploy functions and delete the test anonymous user.

## Custom domain

Hosting → Add custom domain. Add the domain to Authentication → Settings → Authorized domains and to the
reCAPTCHA Enterprise key. Update `ADMIN_LOGIN_URL` in `functions/.env` and redeploy functions.

## Security headers

`firebase.json` sets a strict Content-Security-Policy (`script-src 'self'` plus reCAPTCHA), HSTS,
`X-Frame-Options: DENY`, `nosniff`, a restrictive `Permissions-Policy`, and `no-store`/`noindex` for
`/admin/**`. All third-party JavaScript (Firebase SDK, Bootstrap, icons, QR) is self-hosted from
`public/assets/vendor/`, built by `npm run build`. If you add a third-party origin, update the CSP.

## Vercel

The frontend is a static site and can be served by Vercel instead of Firebase Hosting (output directory
`public`, build command `npm run build`). Copy the headers from `firebase.json` into `vercel.json`, and the rewrites
(`/competition/*/contestant/*` → `/contestant.html`, `/competition/*` → `/competition.html`). The
backend must still be deployed with `firebase deploy --only functions,firestore,storage`.

## Rollback

- Hosting: Hosting → Release history → Roll back.
- Functions: redeploy the previous git tag (`git checkout <tag> && firebase deploy --only functions`).
- Rules: redeploy the previous git tag's rules. Firestore keeps rules history in the console as well.
