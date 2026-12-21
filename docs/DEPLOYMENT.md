# Deployment guide

VoteArena deploys to Firebase: Hosting (static site), Cloud Functions v2, Firestore rules/indexes and
Storage rules. Complete [SETUP.md](SETUP.md) first.

## Pre-flight

```bash
npm ci
npm test            # unit + rules + integration on the emulators — must be green
npm run test:e2e    # browser tests
```

Check that `.env` and `functions/.env` are filled in for the target project and that neither is
committed (`git status` must not list them).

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
