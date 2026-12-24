# VoteArena

**Every Vote Counts. Every Contestant Matters.**

VoteArena is a multi-competition management and digital voting platform. Administrators run many
competitions at once — each with its own contestants, dates, price per vote, bank account and result
visibility. Voters pay by bank transfer; an administrator verifies the transfer; only approved payments
become votes, recorded in an immutable ledger.

Stack: HTML5 · Bootstrap 5 · vanilla ES modules · Lucide icons · Firebase Auth (email/password + TOTP MFA)
· Cloud Firestore · Cloud Storage · Cloud Functions v2 (Node.js 22) · App Check · Firebase Hosting.

## Status

| Phase | Scope | State |
|---|---|---|
| **1** | Project setup, Firebase config, authentication & MFA, Firestore schema, admin role system, security rules, indexes, tests | **Done** |
| **2** | Admin dashboard (KPIs, charts, activity), competition CRUD + lifecycle, contestant CRUD, image upload with in-browser compression, bank accounts | **Done** |
| **3** | Public website, competition and contestant pages, voting calculator, payment submission, status lookup | **Done** |
| **4** | Payment verification engine and centre, immutable vote ledger, aggregation, unique bank references, reversals, adjustments, reconciliation, audit | **Done** |
| 5 | Leaderboards, reports & exports, analytics, notifications, competition closing | Not started |
| 6 | Security audit, performance, deployment hardening | Not started |

All phases so far are covered by **153 automated tests** (41 unit, 23 rules, 68 integration, 21 browser).
A production-readiness audit (December 2026) fixed one critical and four smaller issues; see
[docs/AUDIT_REPORT.md](docs/AUDIT_REPORT.md) for what is verified and what still needs a real deployment.

What works today:

- **Administrators:** sign-in (with TOTP two-step verification on a real project) and a scoped dashboard
  (KPIs, a submissions trend chart, top contestants, recent payments and audit activity). They can
  manage competitions (create, edit, logo and banner upload, publish, open early, unpublish, close,
  complete, archive, delete drafts) and contestants (photo, unique number, bio, socials, activate,
  deactivate, archive, delete when unused). They can also view vote submissions with receipts, manage
  bank accounts, other administrators, platform settings and account security.
- **Payment verification:** verifiers work through a queue of payment proofs (oldest first), compare
  each with the bank statement and receipt, then approve, reject or flag it. Approval credits the votes
  in one atomic transaction that also writes an immutable ledger entry, the aggregates, a financial
  transaction record and an audit entry. It is idempotent, and one bank transfer can credit votes at
  most once. Super admins can reverse payments and make audited manual adjustments. A reconciliation
  check (on demand and nightly) proves that the ledger adds up to every total.
- **The public:** a homepage with live statistics, a competition listing with filters, competition
  pages (countdown, contestants, leaderboard or totals per the visibility setting) and contestant
  profiles. Voters choose their votes in a calculator, and the server sets the amount and issues a
  payment reference with bank details. They then submit a bank transaction reference and an optional
  receipt, and can look up their status with their reference and phone number.
- **Not built yet:** reports and exports, notification delivery (email/SMS), results publishing
  (Phase 5), and the Phase 6 security and deployment hardening.

## Quick start (local, no Firebase account needed)

Everything runs on your computer against a **fake Firebase project, `demo-votearena`**. The `demo-`
prefix means no login, no Google account and no real project is involved, and nothing can reach one.

Requirements (install once): **Node.js 22+** (https://nodejs.org), **Java 25+** (e.g. Temurin from
https://adoptium.net, required by the Firebase emulators), then `npm install -g firebase-tools`.

```bash
npm install     # once: installs the project's packages (including functions/)
npm run dev     # builds, starts all emulators, loads demo data on first run, prints the login details
```

Then open:

- Public site: http://127.0.0.1:5000 (vote in “Miss Delta 2027”)
- Admin console: http://127.0.0.1:5000/admin/login. Sign in as `super@votearena.test`,
  `verifier@votearena.test` or `manager@votearena.test`, password `VoteArena!Dev2026`
- Emulator UI (raw data): http://127.0.0.1:4000

Press **Ctrl+C** to stop. Your local data is saved in `.emulator-data/` and reloaded next time; delete that
folder to start again with fresh demo data.

**“Incorrect email or password” on the admin login?** Stop with Ctrl+C and run `npm run dev` again. Each
start now checks the three demo accounts and repairs them if the saved data is incomplete (for example when
a save on Ctrl+C was cut short); you will see “Repaired saved data” lines in the terminal. The demo accounts
only exist locally: they do not work on a deployed site.

**Windows PowerShell:** if `npm` fails with “running scripts is disabled on this system”, type `npm.cmd`
instead (`npm.cmd install`, `npm.cmd run dev`), or use Command Prompt. If your path contains spaces, wrap
it in quotes: `cd "C:\Users\Your Name\votearena-voting-platform"`.

Advanced: `npm run emulators` starts the emulators without loading data, and `npm run seed` (in a second
terminal, on an empty emulator) loads the demo data.

## Tests

```bash
npm run test:unit      # backend unit tests (no emulator)
npm run test:emulator  # security-rules tests + callable-function integration tests
npm run test:e2e       # Playwright browser tests through the Hosting emulator (CSP headers applied)
npm test               # unit + emulator
```

| Suite | Tests | Covers |
|---|---|---|
| `functions/test/` | 40 | Payment engine input validation and contention retry; permission matrix, grant limits, scope, validation (email, NG phone, IDs), amount calculation, bank-reference normalisation, rate-limit window, audit redaction |
| `tests/rules/` | 23 | Public read limits, no client writes (incl. vote totals and ledger), scoped admin reads, suspension, MFA enforcement in rules, notifications, Storage image/receipt upload rules |
| `tests/integration/` | 66 | **Payments (19):** scope, MFA and role denial; amount-mismatch and state guards; atomic approval (ledger, aggregates, transaction, permanent bank-reference lock, audit, projection, voter status); idempotent re-approval, rejection, flagging, reversal and adjustment; reversed references never reusable; locked completed competitions; expiry; reconciliation incl. tamper detection; **concurrency:** 10 parallel approvals of one submission credit once, 12 parallel approvals for one contestant all add up, two claims on one bank transfer (incl. a re-pointed lock) approve at most once, racing approve/reject, parallel reversals and same-ID adjustments. Competitions (validation, slug lock, branding upload, scope, money rules frozen once open, lifecycle, delete rules); contestants (unique numbers and slugs per competition, photos, status, projections per visibility mode); bank accounts; voting (server-side amount ignoring browser values, time window, inactive or cross-competition contestants, quantity bounds, payment proof ownership, receipt validation, duplicate bank references, verifier notifications, status lookup without data leaks, lifecycle sweep). Plus Phase 1: bootstrap, unauthenticated/non-admin/anonymous denial, MFA enforcement, admin create/promote/update/suspend/reactivate, last-super-admin guard, self-change guard, orphan-user compensation, settings + MFA policy recompute, audit entries, rate limiting |
| `tests/e2e/` | 21 | Payment Verification Centre (checklist-gated approval, rejection, manager denial), reversal from submissions, vote history, adjustment, reconciliation, voter sees reversed status; Phase 1 admin flows; dashboard KPIs and charts; create a competition with a logo, add a contestant with a photo, field-level duplicate-number error, publish; manager scope; homepage; drafts not public; competition and contestant pages; full mobile vote (calculator → reference → receipt upload → status lookup); verifier sees the receipt |

## Repository layout

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — architecture, Firestore schema, permission matrix,
backend function specifications and the milestone plan.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — design, schema, permissions, API
- [docs/SETUP.md](docs/SETUP.md) — Firebase project setup and environment variables
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — deploying rules, indexes, functions and hosting
- [docs/DEPLOY_TEST_WINDOWS.md](docs/DEPLOY_TEST_WINDOWS.md) — step by step: a test deployment to votearena-5962c from Windows
- [docs/ADMIN_GUIDE.md](docs/ADMIN_GUIDE.md) — creating the first Super Administrator, roles, MFA
- [docs/BACKUP.md](docs/BACKUP.md) — Firestore backups, PITR and restore
- [docs/AUDIT_REPORT.md](docs/AUDIT_REPORT.md) — production-readiness audit: what was fixed, tested and not yet verified

## Security principles

- Clients never write business data; every write is a Cloud Function that checks role, scope, MFA and
  input, and writes an audit log entry in the same transaction.
- `admins/{uid}` is the authorisation source of truth for both functions and rules; custom claims are
  only a UI hint. Suspension takes effect on the next request.
- App Check is enforced on callables in production; secrets never live in this repository
  (`.env*` files are git-ignored; see the two `.env.example` files).
