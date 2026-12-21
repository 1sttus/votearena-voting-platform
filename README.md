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
| **1** | Project setup, Firebase config, authentication & MFA, Firestore schema, admin role system, security rules, indexes, tests | **Done — 77 automated tests passing** |
| 2 | Admin dashboard, competition CRUD, contestant CRUD, image upload | Not started |
| 3 | Public website, voting calculator, payment submission | Not started |
| 4 | Payment verification, vote ledger, aggregation, duplicate prevention | Not started |
| 5 | Leaderboards, reports & exports, analytics, notifications, competition closing | Not started |
| 6 | Security audit, performance, deployment hardening | Not started |

What works today: administrator sign-in (with TOTP two-step verification on a real project), a
session guard, the dashboard overview with live statistics and audit activity, full administrator
management (create, edit role/scope/permissions, suspend, reactivate, password-setup links), platform
settings (public profile, MFA policy, bank-account mode), account security (MFA enrolment, password
change), and security rules for every collection the platform will use. **The public voting site,
competitions, contestants and payments are not built yet.**

## Quick start (local, no Firebase account needed)

Requirements: Node.js 22+, **Java 25+** (required by firebase-tools 16 for the emulators),
`npm i -g firebase-tools` (v16+).

```bash
npm install          # also installs functions/ dependencies
npm run emulators    # builds assets, starts Auth/Firestore/Functions/Storage/Hosting emulators
npm run seed         # in a second terminal: creates dev admins + two draft competitions
```

Open http://127.0.0.1:5000/admin/login and sign in as `super@votearena.test`,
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
| `functions/test/` | 24 | Permission matrix, grant limits, scope, validation (email, NG phone, IDs), amount calculation, bank-reference normalisation, rate-limit window, audit redaction |
| `tests/rules/` | 23 | Public read limits, no client writes (incl. vote totals and ledger), scoped admin reads, suspension, MFA enforcement in rules, notifications, Storage image/receipt upload rules |
| `tests/integration/` | 23 | Bootstrap, unauthenticated/non-admin/anonymous denial, MFA enforcement, admin create/promote/update/suspend/reactivate, last-super-admin guard, self-change guard, orphan-user compensation, settings + MFA policy recompute, audit entries, rate limiting |
| `tests/e2e/` | 7 | Login redirect, invalid login, live dashboard stats, create + suspend admin in the UI, suspended login refused, role-restricted navigation |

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
