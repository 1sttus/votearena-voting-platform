# Firebase setup

This guide creates a production Firebase project for VoteArena. For local development you need none of
this — see the README quick start.

## 1. Create the project

1. In the [Firebase console](https://console.firebase.google.com) create a project (e.g. `votearena-prod`).
2. Upgrade to the **Blaze** plan (Cloud Functions require it). Set a budget alert.
3. `firebase login`, then point the `prod` alias in `.firebaserc` at your project ID (it is set to
   `votearena-5962c`; change it if you deploy elsewhere). `demo-votearena` stays the default for local work.

## 2. Authentication

1. **Authentication → Sign-in method**: enable **Email/Password** (not email link) and **Anonymous**
   (anonymous sessions are used by voters from Phase 3 to own their receipt uploads).
2. **Upgrade to Firebase Authentication with Identity Platform** (Authentication → Settings). This is
   required for multi-factor authentication.
3. Enable **TOTP MFA** (not available in the console UI at the time of writing; use the API):
   ```bash
   gcloud auth login
   PROJECT=votearena-prod
   curl -X PATCH "https://identitytoolkit.googleapis.com/admin/v2/projects/${PROJECT}/config?updateMask=mfa" \
     -H "Authorization: Bearer $(gcloud auth print-access-token)" -H "X-Goog-User-Project: ${PROJECT}" \
     -H "Content-Type: application/json" \
     -d '{"mfa":{"providerConfigs":[{"state":"ENABLED","totpProviderConfig":{"adjacentIntervals":5}}]}}'
   ```
4. **Authentication → Settings → Password policy**: require at least 12 characters.
5. **Authorized domains**: add your production domain; remove domains you don't use.
6. **User actions**: disable "Enable create (sign-up)" if your Identity Platform tier offers it — admins
   are created only by the backend. (Anonymous sign-in must stay enabled for voters.)

## 3. Firestore and Storage

1. Create a **Firestore** database in Native mode. Pick a location close to users (e.g. `eur3` or
   `europe-west1`) — it cannot be changed later. Use the same region for functions.
2. Create the default **Storage** bucket in the same location.
3. Rules, indexes and the `rate_limits.expiresAt` TTL policy are deployed from this repository
   (see DEPLOYMENT.md). Do not edit rules in the console.

## 4. App Check

1. **App Check → Apps** → register the web app with **reCAPTCHA Enterprise**; create a site key for your
   domain in Google Cloud (Security → reCAPTCHA Enterprise).
2. Put the **site key** in `.env` as `VA_APP_CHECK_SITE_KEY`.
3. After deploying and confirming traffic shows as verified, **enforce** App Check for Cloud Firestore,
   Cloud Storage and Authentication. Callable functions enforce it already (`ENFORCE_APP_CHECK=true`).

## 5. Environment variables

### Web client — `.env` (repository root)

Copy `.env.example` → `.env`. Values come from **Project settings → Your apps → Web app config**.
They are public identifiers, not secrets.

| Variable | Description |
|---|---|
| `VA_FIREBASE_API_KEY` … `VA_FIREBASE_APP_ID` | Firebase web config |
| `VA_FUNCTIONS_REGION` | Must equal `FUNCTIONS_REGION` |
| `VA_APP_CHECK_SITE_KEY` | reCAPTCHA Enterprise site key |
| `VA_USE_EMULATORS` | `auto` (localhost → emulators), `true`, `false` |

`npm run build` turns these into `public/assets/js/core/config.js` (git-ignored).

### Backend — `functions/.env`

Copy `functions/.env.example` → `functions/.env` (or `functions/.env.<projectId>`).

| Variable | Default | Description |
|---|---|---|
| `FUNCTIONS_REGION` | `europe-west1` | Region for every function |
| `ENFORCE_APP_CHECK` | `true` (prod) / `false` (emulator) | Reject callables without a valid App Check token |
| `HASH_SALT` | dev value | Random string used to hash IPs in audit logs and rate-limit keys (`openssl rand -hex 32`) |
| `ADMIN_LOGIN_URL` | — | Where password-setup links continue to, e.g. `https://vote.example.com/admin/login` |
| `RATE_LIMIT_ADMIN_WRITES_PER_MINUTE` | `60` | Per-admin write limit |
| `RATE_LIMIT_LOGIN_RECORDS_PER_MINUTE` | `10` | Per-admin login-record limit |

Secrets (from Phase 5: email provider keys) go in Secret Manager via
`firebase functions:secrets:set NAME` — never in a file.

## 6. Local development requirements

- Node.js 22+ (`.nvmrc`), firebase-tools 16+, **Java 25+** for the Firestore/Storage emulators.
  On Ubuntu 24.04: `sudo apt-get install openjdk-25-jre-headless`.
- The Auth emulator does not support TOTP enrolment, so MFA *enrolment* can only be exercised on a real
  project. MFA *enforcement* is covered by the automated tests using emulator tokens that carry a
  second-factor claim.
