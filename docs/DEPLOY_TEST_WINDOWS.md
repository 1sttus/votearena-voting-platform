# Deploying a test version from Windows

This puts a **test** version of VoteArena on your real Firebase project `votearena-5962c`, at
`https://votearena-5962c.web.app`. It is meant for trying the platform with real accounts before launch.
Two production protections are left off for now: App Check bot protection and the two-step sign-in
requirement for admins. [DEPLOYMENT.md](DEPLOYMENT.md) covers turning them on before real voters use it.

Run commands in **Command Prompt** (Start → type `cmd`) from the project folder:

```bat
cd "C:\Users\MorningStar TV\votearena-voting-platform"
```

## 1. Firebase console (in your browser)

Open https://console.firebase.google.com and choose **Votearena**.

1. **Upgrade to Blaze.** Click the plan name (bottom left) → **Upgrade** → **Blaze**. Cloud Functions need
   it. A test deployment normally stays inside the free allowance. Set a **budget alert**, e.g. $5, when
   asked.
2. **Authentication** → **Get started** → **Sign-in method**: enable **Email/Password** (leave
   "Email link" off) and **Anonymous**.
3. **Firestore Database** → **Create database** → location **europe-west1 (Belgium)** → **Start in
   production mode**. The location cannot be changed later.
4. **Storage** → **Get started** → **production mode** → location **europe-west1**.
5. **Project settings** (gear icon) → **General** → **Your apps** → click the **Web** icon `</>` →
   nickname `VoteArena web` → **Register app**. Leave this page open. You need the values in
   `firebaseConfig` for step 3.

## 2. Get the latest code

If you downloaded the project with `git clone`, run `git pull`. If you downloaded a ZIP, download it again
from GitHub and replace your folder, but keep `.emulator-data` if you want your local test data. Then:

```bat
npm.cmd install
```

## 3. Website settings: `.env`

In Notepad, create a file with your values from step 1.5 (the `firebaseConfig` names are in brackets):

```ini
VA_FIREBASE_API_KEY=<apiKey>
VA_FIREBASE_AUTH_DOMAIN=votearena-5962c.firebaseapp.com
VA_FIREBASE_PROJECT_ID=votearena-5962c
VA_FIREBASE_STORAGE_BUCKET=<storageBucket, probably votearena-5962c.firebasestorage.app>
VA_FIREBASE_MESSAGING_SENDER_ID=353498706507
VA_FIREBASE_APP_ID=<appId>
VA_FUNCTIONS_REGION=europe-west1
VA_APP_CHECK_SITE_KEY=
VA_USE_EMULATORS=auto
```

**File → Save as** → folder `C:\Users\MorningStar TV\votearena-voting-platform` → **Save as type: All
files** → file name `.env`.

These values are public identifiers, not passwords: every visitor's browser receives them. Still, don't
commit the file. It is already git-ignored.

`npm run dev` keeps working after this. It always uses the local fake project and ignores `.env`.

## 4. Backend settings: `functions\.env.votearena-5962c`

Generate a random salt (used to hash IP addresses):

```bat
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

In Notepad, create the file below and save it in the **functions** folder as `.env.votearena-5962c`
(Save as type: All files). Paste the salt where shown:

```ini
FUNCTIONS_REGION=europe-west1
ENFORCE_APP_CHECK=false
HASH_SALT=<paste the long random value here>
ADMIN_LOGIN_URL=https://votearena-5962c.web.app/admin/login
TRUSTED_PROXY_HOPS=1
```

`ENFORCE_APP_CHECK=false` is for this test only. Turn it on before launch ([SETUP.md](SETUP.md), App Check).

## 5. Deploy

```bat
firebase.cmd login
```

```bat
firebase.cmd deploy --only firestore:rules,firestore:indexes,storage --project prod
```

```bat
firebase.cmd deploy --only functions --project prod
```

The first functions deploy takes 5–15 minutes while Google enables services.

- If it asks how many days to keep container images, answer `1`.
- If it fails with a permissions, Eventarc or "try again" message, wait two minutes and run the same
  command again. First deploys often need a second try.

```bat
firebase.cmd deploy --only hosting --project prod
```

When it finishes it prints **Hosting URL: https://votearena-5962c.web.app**. The public site should
open there. There is no admin account yet.

## 6. Create your Super Administrator

This step uses Google's command-line tool to prove you own the project.

1. Install the **Google Cloud CLI** for Windows: https://cloud.google.com/sdk/docs/install (run the
   installer, accept the defaults, let it open a new terminal).
2. In a **new** Command Prompt:

   ```bat
   gcloud auth application-default login
   ```

   ```bat
   gcloud auth application-default set-quota-project votearena-5962c
   ```

3. Back in the project folder, using your own email and name:

   ```bat
   node functions\scripts\bootstrap-super-admin.js --project votearena-5962c --email you@example.com --name "Your Name" --no-mfa-policy
   ```

   It prints **a one-time password setup link**. Open it, choose a password of at least 12 characters,
   then sign in at https://votearena-5962c.web.app/admin/login.

   `--no-mfa-policy` turns off the two-step sign-in requirement, because TOTP is not yet enabled on the
   project. Turn it on before launch (SETUP.md §2, then **Platform Settings → Security**).

## 7. Try it end to end

1. **Bank accounts** → add the account voters should pay into. **Settings** → select it as the platform
   account.
2. **Competitions** → create one → add contestants → **Publish**.
3. On your phone, open https://votearena-5962c.web.app, vote, and submit a test transfer reference.
4. **Payment verification** → approve it → check that the contestant's votes go up.

## If something goes wrong

- **"Missing web config: …"** while deploying hosting: a value is missing in `.env`.
- **"Could not load the default credentials"** or **"requires a quota project"** in step 6: repeat the
  two `gcloud auth application-default` commands.
- **"active Super Administrator(s) already exist"**: you already created one. Sign in with it, or use
  **Forgot password** on the login page.
- **The website loads but admin actions fail**: the functions deploy did not finish. Run step 5's
  functions command again and check the output for errors.
