# VoteArena — Architecture

> **Every Vote Counts. Every Contestant Matters.**

This document is the authoritative design for VoteArena. It covers the architecture overview, the Firestore
schema, the permission matrix, the backend function specifications and the milestone plan. Sections marked
with a phase number describe work that is designed but not yet built; see the *Implementation status* table
at the end.

---

## 1. Architecture overview

```
 ┌──────────────────────────────────────────────────────────────────────────────┐
 │                         Browser (HTML5 + Bootstrap 5 + ES modules)             │
 │                                                                              │
 │  Public site (/, /competitions, /competition/<slug>, ...)    Admin (/admin/*)  │
 │   - reads public projections directly from Firestore          - Firebase Auth  │
 │   - submits votes / checks status via callable functions        (email+pw,     │
 │   - Anonymous Auth session for receipt uploads                  TOTP MFA)      │
 │   - App Check (reCAPTCHA Enterprise)                           - reads scoped  │
 │                                                                   data under   │
 │                                                                   rules        │
 │                                                                 - every write  │
 │                                                                   is a callable│
 └───────────────┬──────────────────────────────────────┬───────────────────────┘
                 │ reads (rules-enforced)                │ httpsCallable (App Check +
                 ▼                                       ▼  ID token)
 ┌──────────────────────────┐            ┌─────────────────────────────────────────┐
 │  Cloud Firestore          │◀──────────│  Cloud Functions v2 (Node.js 22)          │
 │  firestore.rules:         │  Admin SDK │   - authorisation: admins/{uid} is the   │
 │  - clients never write    │  (bypasses │     source of truth (role, permissions,  │
 │    business data          │   rules)   │     competition scope, status, MFA)      │
 │  - scoped admin reads     │            │   - validation, amount calculation       │
 │  - public projections     │            │   - atomic transactions, idempotency     │
 └──────────────────────────┘            │   - audit log in the same transaction    │
 ┌──────────────────────────┐            │   - rate limiting (Firestore counters)   │
 │  Cloud Storage            │◀──────────│   - scheduled jobs: closing, notification│
 │  storage.rules:           │            │     retries, reconciliation              │
 │  - images: scoped admins  │            └─────────────────────────────────────────┘
 │  - receipts: owner of the │                         │
 │    submission (anon uid)  │                         ▼
 └──────────────────────────┘                 Email provider (SMTP / API) — Phase 5
```

### Key decisions

| Decision | Reason |
|---|---|
| **All business writes go through Cloud Functions.** Firestore rules deny client writes to every business collection. | Role checks, amount calculation, idempotency and audit logging cannot be trusted to the browser. |
| **`admins/{uid}` is the source of truth for authorisation**; custom claims (`role`) only mirror it for the UI. | Suspension and role changes take effect on the next request; the rules and the backend read the same document. |
| **Effective permissions are computed once, by the backend, and stored on the admin document** (`permissions[]`). | Rules and functions evaluate the same list; the role matrix lives in one file (`functions/src/lib/roles.js`). |
| **Canonical `contestants` are admin-only; the public reads `public_contestants`**, a projection written by functions. | Firestore rules cannot hide individual fields. When a competition's `resultVisibility` hides totals, the projection omits them. |
| **Votes are a ledger** (`vote_records`), immutable; contestant totals are aggregates updated in the same transaction. Corrections are new `ADJUSTMENT`/`REVERSAL` entries. | Auditability, reconciliation, no silent overwrites. |
| **Uniqueness via lock documents** in `unique_keys` (`contestantNumber:{competitionId}:{n}`, `bankRef:{normalised}`), created inside transactions. | Firestore has no unique constraints; a transactional `create` of a deterministic ID is atomic. |
| **Server time only.** Voting windows are enforced with `Timestamp.now()` in functions; countdowns are cosmetic. | Clients control their clocks. |
| **Voters use Anonymous Auth.** The anonymous UID is stamped on the submission and checked by Storage rules for receipt uploads. | Receipts can be uploaded directly to Storage without opening the bucket to the world. |
| **`demo-votearena` project ID for local work.** | The Emulator Suite runs with no credentials and can never touch production. |

### Repository layout

```
votearena/
├── firebase.json, .firebaserc        Firebase project, hosting headers (CSP), emulator ports
├── firestore.rules                   Firestore security rules (all collections, all phases)
├── firestore.indexes.json            Composite indexes
├── storage.rules                     Storage security rules
├── .env.example                      Web-client configuration template (root)
├── functions/
│   ├── .env.example                  Backend configuration template
│   ├── src/index.js                  Function exports
│   ├── src/lib/                      roles, schema, validation, errors, auth guard,
│   │                                 audit, rate limiter, admin service, settings
│   ├── src/callable/                 HTTPS callable functions, one module per domain
│   ├── scripts/                      bootstrap-super-admin.js, seed-emulator.js
│   └── test/                         unit tests (node:test, no emulator needed)
├── public/                           Firebase Hosting root (static site)
│   ├── admin/                        admin pages
│   └── assets/{css,js,vendor}        design system, ES modules, built vendor files
├── scripts/                          build-vendor.mjs, generate-web-config.mjs
├── tests/
│   ├── rules/                        security-rules tests (Firestore + Storage emulators)
│   ├── integration/                  callable-function tests (Auth + Firestore + Functions)
│   └── e2e/                          Playwright browser tests (Hosting emulator)
└── docs/                             this file, setup, deployment, admin, backup guides
```

---

## 2. Firestore schema

Conventions: IDs are Firestore auto-IDs unless stated. Timestamps are Firestore `Timestamp`s written with
server time. Money is stored as **integers in the minor unit (kobo)** to avoid floating point errors and
displayed as naira (`amountMinor / 100`). Every document that belongs to a competition carries a
`competitionId` field (including `competitions` itself) so rules can scope queries.

Legend — **W**: who writes. *fn* = Cloud Functions only.

### `competitions/{competitionId}` — W: fn
| Field | Type | Notes |
|---|---|---|
| competitionId | string | = document ID |
| title | string | 3–120 chars |
| slug | string | unique, `[a-z0-9-]`, lock `unique_keys/slug:{slug}` |
| description | string | ≤ 5,000 chars |
| logoUrl, bannerUrl | string \| null | Storage download URLs |
| startDate, endDate | Timestamp | `endDate > startDate`; voting allowed in `[startDate, endDate)` |
| gracePeriodHours | number | verification of pre-deadline payments allowed until `endDate + grace` |
| status | enum | `DRAFT`, `SCHEDULED`, `ACTIVE`, `CLOSED`, `COMPLETED`, `ARCHIVED` |
| isPublic | bool | published flag; public may read only when `true` |
| pricePerVoteMinor | int | e.g. 10000 = ₦100 |
| currency | string | `NGN` |
| minVoteQuantity, maxVoteQuantity | int | per submission, `1 ≤ min ≤ max ≤ 100000` |
| resultVisibility | enum | `LIVE_COUNTS`, `LIVE_LEADERBOARD`, `COUNTS_ONLY`, `HIDDEN` |
| resultsPublished | bool | final results published by a super admin |
| bankAccountId | string \| null | used when platform `bankAccountMode = PER_COMPETITION` |
| allowPublicRegistration | bool | reserved for contestant self-registration |
| categories | string[] | allowed contestant categories |
| contestantCount | int | maintained by fn |
| createdBy, createdAt, updatedAt | | |

### `contestants/{contestantId}` — W: fn — admin-only read
contestantId, competitionId, contestantNumber (int, unique per competition, lock
`unique_keys/contestantNumber:{competitionId}:{n}`), fullName, slug (unique per competition), biography,
photoUrl, category, socialLinks `{instagram, facebook, x, tiktok, website}`, status (`ACTIVE`, `INACTIVE`,
`ARCHIVED`), approvedVoteTotal (int, aggregate of ledger), createdAt, updatedAt.
Contestants with `approvedVoteTotal > 0` or any ledger entry are archived, never deleted.

### `public_contestants/{contestantId}` — W: fn — public read when `isPublic`
Projection of a contestant: competitionId, competitionSlug, contestantNumber, fullName, slug, biography,
photoUrl, category, socialLinks, isPublic (competition published **and** contestant `ACTIVE`),
`voteTotal` (present only when visibility is `LIVE_COUNTS`, `LIVE_LEADERBOARD` or `COUNTS_ONLY`),
`rank` (present only for `LIVE_LEADERBOARD`), updatedAt.

### `voting_submissions/{submissionId}` — W: fn
| Field | Notes |
|---|---|
| paymentReference | unique, human-friendly, e.g. `VA-7K2M-9QXD`, lock `unique_keys/payRef:{ref}` |
| competitionId, contestantId | |
| competitionTitle, contestantName, contestantNumber | display snapshots |
| voteQuantity | int, within competition min/max |
| pricePerVoteMinor, amountMinor, currency | **computed server-side** at creation |
| voter `{fullName, phone, email}` | private; never returned by public endpoints |
| voterUid | anonymous Auth UID that created it (receipt upload ownership) |
| lookupKeyHash | SHA-256 of reference + phone (secure status lookup) |
| bankAccountSnapshot `{bankAccountId, bankName, accountName, accountNumber}` | frozen at creation |
| bankTransactionReference, bankTransactionRefNormalized | submitted by voter |
| receiptPath | Storage path or null |
| status | `AWAITING_PAYMENT` → `PENDING` ⇄ `FLAGGED` → `APPROVED` \| `REJECTED`; `APPROVED` → `REVERSED`; `AWAITING_PAYMENT` → `EXPIRED` (deadline passed) |
| rejectionReason, flagReason, flaggedBy, flaggedAt | |
| reviewedBy, reviewedAt, reviewNote, verifiedAmountMinor, voteRecordId | set on approval/rejection |
| reversalReason, reversedBy, reversedAt, reversalRecordId | set on reversal |
| createdAt, submittedAt, updatedAt | `submittedAt` decides grace-period eligibility |

### `transactions/{submissionId}` — W: fn
Financial verification record, created on approval with `tx.create` (keyed by submission ID ⇒ at most one
per submission): transactionId, competitionId, contestantId, submissionId, paymentReference, voteQuantity,
amountMinor, currency, bankTransactionReference(Normalized), bankAccountSnapshot, status (`CONFIRMED`,
`REVERSED`), verifiedBy, verifiedByEmail, verifiedAt, voteRecordId, reversedAt, reversedBy, reversalReason.
Revenue = sum of `amountMinor` where `status == CONFIRMED`.

### `vote_records/{voteRecordId}` — W: fn — immutable ledger
voteRecordId, actionType (`PAYMENT_APPROVAL`, `ADJUSTMENT`, `REVERSAL`), competitionId, contestantId,
submissionId and paymentReference (null for adjustments), **votes** (signed int), amountMinor (signed),
contestantTotalBefore, contestantTotalAfter, reason, actorUid, actorEmail, actorRole, ipHash, createdAt.

Entries are only ever created (`tx.create`), never updated or deleted, and always with a deterministic ID,
so a retried or concurrent request cannot create a second entry:
`approval_{submissionId}`, `reversal_{submissionId}`, `adjust_{requestId}` (the client generates one
request ID per adjustment dialog). A reversal never edits the approval entry; it adds a negative one.

**Invariant**, checked by `voteReconcile` and the daily `voteLedgerReconciliation` job:
for every contestant `approvedVoteTotal == Σ votes`, and `competition_stats.totalVotes == Σ votes` for the competition.

### `bank_accounts/{bankAccountId}` — W: fn — super admin read
bankName, accountName, accountNumber (10-digit NUBAN), status (`ACTIVE`, `INACTIVE`), scope (`PLATFORM`,
`COMPETITION`), competitionId (when scope is `COMPETITION`), createdBy, createdAt, updatedAt.
No banking credentials are ever stored.

### `admins/{uid}` — W: fn
uid, email, displayName, role (`SUPER_ADMIN`, `VERIFICATION_ADMIN`, `COMPETITION_MANAGER`),
extraPermissions (subset of the grantable list), **permissions** (effective, computed), competitionIds
(assigned scope, ≤ 30 for rules `in` queries), allCompetitions (bool, `true` for super admins),
status (`ACTIVE`, `SUSPENDED`), mfaRequired (bool, computed from role + platform policy),
createdBy, createdAt, updatedAt, lastLoginAt.

### `audit_logs/{logId}` — W: fn — `audit.read`
action (e.g. `admin.create`, `payment.approve`), actorUid, actorEmail, actorRole, targetType, targetId,
competitionId (nullable), summary, changes `{before, after}` (sanitised, no secrets), metadata
`{ipHash, userAgent}`, createdAt. Written in the same transaction as the change it records.

### `notifications/{notificationId}` — W: fn (recipient may set `readAt`)
type (`PAYMENT_SUBMITTED`, `PAYMENT_APPROVED`, ...), channel (`IN_APP`, `EMAIL`, later `SMS`, `WHATSAPP`),
recipientUid (in-app) or recipientAddress (email/phone), competitionId, title, body, data, status
(`PENDING`, `SENT`, `FAILED`, `DEAD`), attempts, nextAttemptAt, lastError, readAt, createdAt.

### `platform_settings/{docId}` — W: fn
- `public`: platformName, tagline, supportEmail, supportPhone, defaultCurrency — public read.
- `global`: bankAccountMode (`PLATFORM` \| `PER_COMPETITION`), platformBankAccountId,
  security `{mfaRequiredRoles[]}`, updatedBy, updatedAt — super admin read.

### Internal (no client access)
- `unique_keys/{key}` — uniqueness locks: `{ownerType, ownerId, createdAt}`.
- `rate_limits/{hash}` — fixed-window counters: `{count, windowStart, expiresAt}` (TTL policy on `expiresAt`).
- `unique_keys/approvedBankRef:{normalised}` — permanent lock created on approval and never released: one
  bank transfer can credit votes at most once, even if the submit-time `bankRef:` lock were lost or re-pointed.
- `competition_stats/{competitionId}` — aggregates updated in the same transaction as each ledger entry:
  totalVotes, paymentVotes, adjustmentVotes, adjustments, approvedAmountMinor, approvedSubmissions,
  rejectedSubmissions, reversedSubmissions, reversedVotes, updatedAt. Readable by admins with
  `competitions.read` in scope. (A single document handles roughly one write per second per competition;
  manual verification is far below that. Shard it if automated approval is ever added.)

---

## 3. Permission matrix

Permissions are strings; a role grants a default set and a super admin may grant a *limited* set of extra
permissions to non-super roles. Non-super admins act only within `competitionIds`.

| Permission | Super Admin | Verification Admin | Competition Manager | Grantable extra |
|---|:-:|:-:|:-:|:-:|
| `competitions.read` | ✅ all | ✅ assigned | ✅ assigned | — |
| `competitions.create` | ✅ | | | |
| `competitions.update` (details, images) | ✅ | | ✅ assigned | |
| `competitions.publish` (publish/unpublish/schedule/activate) | ✅ | | | |
| `competitions.close` (close voting, complete) | ✅ | | | |
| `competitions.archive` | ✅ | | | |
| `contestants.read` | ✅ | ✅ assigned | ✅ assigned | ✅ |
| `contestants.manage` (add/edit/photo/activate/deactivate/archive) | ✅ | | ✅ assigned | ✅ |
| `submissions.read` (submissions, verification history) | ✅ | ✅ assigned | | ✅ |
| `payments.verify` (approve, reject, flag) | ✅ | ✅ assigned | | ✅ |
| `votes.adjust` | ✅ | | | |
| `reports.competition` (analytics) | ✅ | | ✅ assigned | ✅ |
| `reports.financial` | ✅ | | | ✅ |
| `results.publish` | ✅ | | | |
| `bank_accounts.read` / `bank_accounts.manage` | ✅ | | | |
| `admins.manage` | ✅ | | | |
| `settings.manage` | ✅ | | | |
| `audit.read` | ✅ | | | |

**Public visitor (no admin document):** read published competitions, `public_contestants`,
`platform_settings/public`; call `votingCreateSubmission`, `votingSubmitPayment`, `votingLookupStatus`;
upload a receipt for a submission created by their own anonymous session.

Additional invariants enforced by the backend:
- An admin cannot change their own role, permissions or status.
- The last active super admin cannot be suspended or demoted.
- Suspension revokes refresh tokens and clears custom claims immediately.
- Roles in `platform_settings/global.security.mfaRequiredRoles` must present an ID token with
  `firebase.sign_in_second_factor`; enforced by both functions and rules (`mfaRequired` on the admin doc).

---

## 4. Backend function specifications

All callables are Firebase Functions v2 `onCall`, region from `FUNCTIONS_REGION`, App Check enforced in
production (`ENFORCE_APP_CHECK=true`). Every callable returns plain JSON; errors are `HttpsError` with codes
`unauthenticated`, `permission-denied`, `invalid-argument`, `not-found`, `already-exists`,
`failed-precondition` (incl. `details.reason = "mfa-required"`), `resource-exhausted` (rate limit).

### Phase 1 — implemented

| Function | Caller | Input | Behaviour |
|---|---|---|---|
| `adminGetSelf` | signed-in user | `{recordLogin?: bool}` | Returns the caller's admin profile, effective permissions, scope and `mfaSatisfied`. Exempt from the MFA check so the UI can route to enrolment. `recordLogin` stamps `lastLoginAt` and writes `auth.login` audit (rate limited). |
| `adminCreate` | `admins.manage` | `{email, displayName, role, competitionIds[], extraPermissions[]}` | Creates (or promotes an existing non-admin) Auth user, writes admin doc + claims + audit atomically, returns a one-time password-setup link. |
| `adminUpdate` | `admins.manage` | `{uid, displayName?, role?, competitionIds?, extraPermissions?}` | Recomputes permissions/mfaRequired, syncs claims, audit. Blocks self-change and last-super-admin demotion. |
| `adminSetStatus` | `admins.manage` | `{uid, status, reason}` | Suspend/reactivate. Suspension disables the Auth user, revokes tokens, clears claims. |
| `adminGeneratePasswordLink` | `admins.manage` | `{uid}` | New password-setup/reset link for an admin; audited. |
| `settingsUpdate` | `settings.manage` | `{public?: {...}, global?: {bankAccountMode, security: {mfaRequiredRoles}}}` | Whitelisted fields only; recomputes `mfaRequired` on all admins when the MFA policy changes; audit. |

Bootstrap: `functions/scripts/bootstrap-super-admin.js` (Admin SDK, run by the operator) creates the first
super admin and default settings. There is no HTTP endpoint that can create the first admin.

### Phases 2–3 — implemented

| Function | Permission | Input | Behaviour |
|---|---|---|---|
| `competitionCreate` | `competitions.create` | `{competitionId?, title, slug?, description, startDate, endDate, gracePeriodHours, pricePerVoteMinor, minVoteQuantity, maxVoteQuantity, resultVisibility, categories[], featured, bankAccountId?, logoPath?, bannerPath?}` | Validates every field (end after start, ≤ 366 days, integer kobo price). Takes the `competitionSlug:` lock, re-validates uploaded images in Storage (path, type, size) and creates a `DRAFT`, with audit. Only `bank_accounts.manage` may set `bankAccountId`. |
| `competitionUpdate` | `competitions.update` (scoped) | `{competitionId, …changed fields}` | Partial update. Price, quantity limits and start date are frozen once voting has opened. Swaps the slug lock, deletes replaced images and refreshes the public projections when the title, slug or visibility changes. |
| `competitionSetStatus` | `.publish` / `.close` / `.archive` | `{competitionId, action}` | Actions: `publish`, `activate`, `unpublish`, `close`, `complete`, `archive`. Unpublish is refused once submissions exist, and complete while any are `PENDING`/`FLAGGED`. Returns `{status, warnings}`. |
| `competitionDelete` | `competitions.archive` | `{competitionId}` | Only for drafts with no contestants and no submissions. |
| `contestantCreate / Update` | `contestants.manage` (scoped) | `{competitionId, contestantId?, fullName, contestantNumber, biography, category, socialLinks, featured, photoPath?}` | Per-competition `contestantNumber:` and `contestantSlug:` locks (`-2` suffixes for duplicate names). Validates the photo, keeps `contestantCount` in step and writes the projection. |
| `contestantSetStatus` | `contestants.manage` | `{contestantId, status}` | `ACTIVE ⇄ INACTIVE ⇄ ARCHIVED`. Inactive and archived contestants disappear from the public projection. |
| `contestantDelete` | `contestants.manage` | `{contestantId}` | Only with 0 votes, no submissions and no ledger entries; otherwise archive. |
| `bankAccountCreate / Update / SetStatus` | `bank_accounts.manage` | `{bankName, accountName, accountNumber (10-digit NUBAN), scope, competitionId?, label}` | Scope is fixed after creation. The current platform account cannot be deactivated. Submissions keep their own snapshot. |
| `votingCreateSubmission` | public (anonymous auth, App Check, 15/uid + 60/IP per 10 min) | `{competitionId, contestantId, voteQuantity, consent, voter{fullName, phone, email?}, website}` | `website` is a honeypot. Checks the voting window on server time, an `ACTIVE` contestant in that competition and the quantity limits. **The amount comes only from `voteQuantity × pricePerVoteMinor`; any amount sent by the browser is ignored.** Issues a `VA-XXXX-XXXX` reference (lock, retried) and a bank snapshot; status `AWAITING_PAYMENT`, due within 48 h or by the end of the grace period. |
| `votingSubmitPayment` | public — same anonymous uid, or the voter's phone as proof | `{submissionId, bankTransactionReference, payerName?, receiptPath?, phone?}` | Normalised `bankRef:` lock: one live submission per bank transfer. Validates the receipt under `receipts/{cid}/{sid}/`; status becomes `PENDING`; in-app notification to scoped verifiers. |
| `votingLookupStatus` | public (20/uid, 30/IP) | `{reference, phone}` | Salted-hash, constant-time compare; generic not-found on mismatch. Never returns voter details; bank details only while awaiting payment; `FLAGGED` is shown as `PENDING`. |
| `competitionLifecycleSweep` | scheduler (every 5 min) | — | Moves `SCHEDULED→ACTIVE→CLOSED` on server time and writes audit. Voting checks never depend on this: they recompute the phase from the dates. |

### Phase 4 — implemented

All of these run one Firestore transaction (`runTx`: the SDK's retries plus up to 6 more with jittered
back-off on contention, which is safe because every operation is idempotent). Exhausted retries return
`aborted` and the client may retry. Every success writes an audit entry in the same transaction.

| Function | Permission | Input | Behaviour |
|---|---|---|---|
| `paymentApprove` | `payments.verify` (scoped, MFA per policy) | `{submissionId, expectedAmountMinor, note?}` | Reads the submission, competition, contestant, ledger entry, both bank-reference locks and stats, then checks: already `APPROVED` with a ledger entry → returns `{alreadyApproved: true}` and writes nothing. Otherwise requires `PENDING`/`FLAGGED`; `expectedAmountMinor` (what the verifier confirmed) **equal to the stored server-computed amount**; stored amount = quantity × price; competition not `COMPLETED`/`ARCHIVED`; proof submitted before the grace period ended; contestant in this competition and not archived; the `bankRef:` lock owned by this submission; no `approvedBankRef:` lock owned by another. Then creates the `approval_{id}` ledger entry, increments the contestant total and `competition_stats`, creates the `approvedBankRef:` lock and the `transactions` doc, and marks the submission `APPROVED`. Afterwards it refreshes the public projection (the whole leaderboard when ranks are shown). |
| `paymentReject` | `payments.verify` (scoped) | `{submissionId, reason (≥5)}` | `PENDING`/`FLAGGED` → `REJECTED`; the reason is shown to the voter. Repeating it is a no-op. The bank reference is released for a genuine retry. |
| `paymentFlag` | `payments.verify` (scoped) | `{submissionId, reason, flagged = true}` | `PENDING ⇄ FLAGGED` with an internal note. Voters still see “pending”. |
| `paymentReverse` | `votes.adjust` (scoped) | `{submissionId, reason (≥10), confirmation: "REVERSE {paymentReference}"}` | `APPROVED` → `REVERSED`. Creates `reversal_{id}` with negative votes and amount, decrements the aggregates and marks the transaction `REVERSED`. Refused if the total would go negative or the competition is completed/archived. Repeating it is a no-op. The bank reference stays locked forever. |
| `voteAdjust` | `votes.adjust` (scoped) | `{contestantId, delta (non-zero int, ±1,000,000), reason (≥10), requestId, confirmation: "ADJUST"}` | Creates `adjust_{requestId}`. The same request ID returns `{alreadyApplied: true}`; the same ID with a different delta → `already-exists`. Never below zero; refused for completed/archived competitions. |
| `voteReconcile` | `reports.competition` (scoped) | `{competitionId}` | Read-only check: sums the ledger per contestant and compares it with `approvedVoteTotal` and `competition_stats.totalVotes`. Returns per-contestant rows, `ok` and orphan entries. Rebuilds the public projection and writes an audit entry (mismatches are also logged as errors). |
| `voteLedgerReconciliation` | scheduler (daily 03:17 Africa/Lagos) | — | Runs the same check for every `ACTIVE`/`CLOSED` competition. |
| `competitionLifecycleSweep` (extended) | scheduler (5 min) | — | Also moves `AWAITING_PAYMENT` submissions past `paymentDueBy` to `EXPIRED`. |

### Phase 5 — specified

| Function | Phase | Permission | Summary |
|---|---|---|---|
| `resultsPublish` | 5 | `results.publish` | Requires zero unresolved pending (or explicit exclusion list) after grace period. |
| `reportsExport` | 5 | `reports.*` | CSV/XLSX/PDF generation server-side. |
| closing-soon notifications | 5 | scheduler | Added to the lifecycle sweep. |
| `scheduledNotificationDispatch` | 5 | scheduler (1 min) | Retries `PENDING/FAILED` notifications with exponential backoff; marks `DEAD` after N attempts. |
| Reconciliation alerts | 5 | scheduler | The daily check exists (Phase 4); Phase 5 adds notifications to super admins on mismatch. |

---

## 5. Milestone plan

| Phase | Scope | Exit criteria |
|---|---|---|
| **1** | Project init, Firebase config, auth (email/password + TOTP MFA), schema, admin role system, security rules, indexes, first tests | Rules tests, unit tests and function integration tests pass on the Emulator Suite; admin can log in and manage admins in the browser. |
| 2 | Admin dashboard shell, competition CRUD, contestant CRUD, image upload + compression | CRUD + uniqueness tests; Storage upload tests. |
| 3 | Public homepage, listing, competition & contestant pages, voting calculator, submission flow | Submission tests incl. server-side amount and time-window enforcement. |
| 4 | Payment verification centre, ledger, aggregation, duplicate prevention, audit | Concurrency/idempotency tests (parallel approvals credit once). |
| 5 | Leaderboards, reports/exports, analytics, notifications, closing system | Visibility-mode tests, lifecycle scheduler tests, reconciliation tests. |
| 6 | Full test pass, security audit, performance, deployment docs | All critical tests green; deployment dry-run documented. |

---

## 6. Implementation status

| Area | Status |
|---|---|
| Architecture, schema, permission matrix, API spec | Phase 1 — done (this document) |
| Firebase project config, hosting headers, emulator config | Phase 1 — done |
| Firestore rules (all collections), Storage rules, indexes | Phase 1 — done, tested |
| Admin role system (backend) | Phase 1 — done, tested |
| Admin login, MFA challenge/enrolment, admin management UI | Phase 1 — done; TOTP MFA cannot run on the Auth emulator (see `docs/SETUP.md`) |
| Competition, contestant and bank-account services + callables, lifecycle sweep | Phase 2 — done, tested (integration) |
| Admin dashboard (KPIs, Chart.js charts with data tables, payment and audit activity), Competitions, Contestants, Voting Submissions (read-only, receipts), Bank Accounts, platform bank account setting | Phase 2 — done, tested (e2e) |
| Image upload: browser compression to WebP, Storage rules, server re-validation | Phase 2 — done, tested |
| Public site: home, competitions, competition and contestant pages (hosting rewrites), how-to-vote, terms, privacy | Phase 3 — done, tested (e2e) |
| Voting: calculator, submission, bank details, payment proof with receipt, status lookup, resume on device | Phase 3 — done, tested (integration + e2e) |
| Payment verification engine (approve, reject, flag, reverse, adjust, reconcile), immutable ledger, aggregates, permanent bank-reference lock, expiry | Phase 4 — done, tested (unit + integration incl. concurrency/idempotency + e2e) |
| Payment Verification Centre, reversal dialog, vote history, adjustment and reconciliation UI | Phase 4 — done, tested (e2e) |
| Reports/exports, notification dispatch, results publishing | Phase 5 — not started |
