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
| 4 | Payment verification, vote ledger, aggregation, duplicate prevention | Not started |
| 5 | Leaderboards, reports & exports, analytics, notifications, competition closing | Not started |
| 6 | Security audit, performance, deployment hardening | Not started |

All phases so far are covered by **118 automated tests** (33 unit, 23 rules, 47 integration, 15 browser).

What works today:

- **Administrators:** sign-in (with TOTP two-step verification on a real project) and a scoped dashboard
  (KPIs, a submissions trend chart, top contestants, recent payments and audit activity). They can
  manage competitions (create, edit, logo and banner upload, publish, open early, unpublish, close,
  complete, archive, delete drafts) and contestants (photo, unique number, bio, socials, activate,
  deactivate, archive, delete when unused). They can also view vote submissions with receipts, manage
  bank accounts, other administrators, platform settings and account security.
- **The public:** a homepage with live statistics, a competition listing with filters, competition
  pages (countdown, contestants, leaderboard or totals per the visibility setting) and contestant
  profiles. Voters choose their votes in a calculator, and the server sets the amount and issues a
  payment reference with bank details. They then submit a bank transaction reference and an optional
  receipt, and can look up their status with their reference and phone number.
- **Not built yet:** payment approval and rejection, the vote ledger and crediting (Phase 4). Vote
  submissions stay `PENDING` until then. No vote is ever credited without approval.

## Quick start (local, no Firebase account needed)

Requirements: Node.js 22+, **Java 25+** (required by firebase-tools 16 for the emulators),
`npm i -g firebase-tools` (v16+).

```bash
npm install          # also installs functions/ dependencies
npm run emulators    # builds assets, starts Auth/Firestore/Functions/Storage/Hosting emulators
npm run seed         # in a second terminal: dev admins, a bank account, 3 competitions, 9 contestants, sample votes
```

Open http://127.0.0.1:5000 for the public site (vote in “Miss Delta 2027”), and
http://127.0.0.1:5000/admin/login to sign in as `super@votearena.test`,
`verifier@votearena.test` or `manager@votearena.test` — password `VoteArena!Dev2026`.
The Emulator UI is at http://127.0.0.1:4000.

The local project ID is `demo-votearena`; the `demo-` prefix guarantees nothing can reach a real project.

## Tests

```bash
npm run test:unit      # backend unit tests (no emulator)
npm run test:emulator  # security-rules tests + callable-function integration tests
npm run test:e2e       # Playwright browser tests through the Hosting emulator (CSP headers applied)
npm test               # unit + emulator
```

| Suite | Tests | Covers |
|---|---|---|
| `functions/test/` | 33 | Permission matrix, grant limits, scope, validation (email, NG phone, IDs), amount calculation, bank-reference normalisation, rate-limit window, audit redaction |
| `tests/rules/` | 23 | Public read limits, no client writes (incl. vote totals and ledger), scoped admin reads, suspension, MFA enforcement in rules, notifications, Storage image/receipt upload rules |
| `tests/integration/` | 47 | Competitions (validation, slug lock, branding upload, scope, money rules frozen once open, lifecycle, delete rules); contestants (unique numbers and slugs per competition, photos, status, projections per visibility mode); bank accounts; voting (server-side amount ignoring browser values, time window, inactive or cross-competition contestants, quantity bounds, payment proof ownership, receipt validation, duplicate bank references, verifier notifications, status lookup without data leaks, lifecycle sweep). Plus Phase 1: bootstrap, unauthenticated/non-admin/anonymous denial, MFA enforcement, admin create/promote/update/suspend/reactivate, last-super-admin guard, self-change guard, orphan-user compensation, settings + MFA policy recompute, audit entries, rate limiting |
| `tests/e2e/` | 15 | Phase 1 admin flows; dashboard KPIs and charts; create a competition with a logo, add a contestant with a photo, field-level duplicate-number error, publish; manager scope; homepage; drafts not public; competition and contestant pages; full mobile vote (calculator → reference → receipt upload → status lookup); verifier sees the receipt |

## Repository layout

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — architecture, Firestore schema, permission matrix,
backend function specifications and the milestone plan.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — design, schema, permissions, API
- [docs/SETUP.md](docs/SETUP.md) — Firebase project setup and environment variables
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — deploying rules, indexes, functions and hosting
- [docs/ADMIN_GUIDE.md](docs/ADMIN_GUIDE.md) — creating the first Super Administrator, roles, MFA
- [docs/BACKUP.md](docs/BACKUP.md) — Firestore backups, PITR and restore

## Security principles

- Clients never write business data; every write is a Cloud Function that checks role, scope, MFA and
  input, and writes an audit log entry in the same transaction.
- `admins/{uid}` is the authorisation source of truth for both functions and rules; custom claims are
  only a UI hint. Suspension takes effect on the next request.
- App Check is enforced on callables in production; secrets never live in this repository
  (`.env*` files are git-ignored; see the two `.env.example` files).
