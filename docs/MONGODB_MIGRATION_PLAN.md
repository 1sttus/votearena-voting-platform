# MongoDB migration plan

Status: **proposal, not started.** Nothing in the codebase uses MongoDB yet. This plan replaces Cloud
Firestore with MongoDB Atlas while keeping the rest of the stack (Firebase Auth, App Check, Cloud Functions,
Hosting, Storage) and every behaviour already tested in Phases 1–4.

## 1. What Firestore does today (inventory, commit `dabacf9`)

| Role | Where | Size |
|---|---|---|
| Business data and transactions | `functions/src/lib/*Service.js`, `audit.js`, `authz.js`, `projection.js`, `rateLimit.js`, `settings.js`, `scheduled/lifecycle.js`, `callable/admins.js`, `callable/settings.js` | 14 files, ≈2,650 lines in `lib/`, 19 `runTransaction` call sites |
| **Browser reads, authorised by security rules** | Public: `public/data.js`, `public/layout.js`. Admin: `admin/scope.js` and the pages `overview`, `competitions`, `contestants`, `submissions`, `payments`, `bank-accounts`, `administrators`, `settings` | 11 files, queries on 8 collections, including server-side `count()` and `sum()` aggregations |
| Authorisation for uploads | `storage.rules` reads `admins/{uid}` and `voting_submissions/{id}` from Firestore | 5 cross-service lookups |
| Uniqueness | `unique_keys` lock documents: competition slug, contestant number and slug, payment reference, live bank reference, permanent approved bank reference | 6 lock types |
| Tests | Firestore and Storage rules tests (23); integration tests through the Firestore emulator (66) | |

Collections: `competitions`, `contestants`, `public_contestants`, `voting_submissions`, `transactions`,
`vote_records`, `competition_stats`, `bank_accounts`, `admins`, `audit_logs`, `notifications`,
`platform_settings`, `unique_keys`, `rate_limits`.

**The largest change is the second row.** MongoDB has no equivalent of Firestore security rules, so a browser
cannot query it directly. Every page that reads Firestore today must call a server endpoint instead, and every
rule must be re-implemented as server-side authorisation.

## 2. Target architecture

```
Browser ──(Firebase ID token + App Check)──▶ Cloud Functions v2 (europe-west1)
   │                                              │  MongoDB Node driver, one cached client per instance
   │                                              ▼
   │                                        MongoDB Atlas replica set (GCP europe-west1)
   └──(signed URLs issued by functions)───▶ Firebase/Cloud Storage
```

- **Database:** MongoDB Atlas on Google Cloud, in the same region as the functions (Belgium). It must be a
  replica set, because multi-document transactions are required for approvals. Every Atlas tier is a
  replica set; production should use a dedicated tier (M10 or above) for backups, private networking and
  predictable performance.
- **Compute:** stays on Cloud Functions v2. The `MongoClient` is created once per instance and reused, with
  `maxPoolSize` ≈ 5. Total connections ≈ `maxInstances × pool`, which must stay under the Atlas tier's
  limit.
- **Credentials:** `MONGODB_URI` is stored in Google Secret Manager (`defineSecret`) and only attached to
  functions that need it. It never goes to the browser or the repository. `.env.example` documents it.
- **Network from Functions to Atlas.** Cloud Functions has no fixed outgoing IP. One of these is needed:
  1. **Recommended:** Serverless VPC Access connector + Cloud NAT with a static IP that is on the Atlas IP
     access list. This has a monthly cost.
  2. Atlas Private Service Connect endpoint (M10+). Most private, more setup.
  3. Atlas access list `0.0.0.0/0` with TLS and a strong, least-privilege database user. Cheapest;
     acceptable only for development or staging.
- **Unchanged:** Firebase Auth (email/password, TOTP MFA, anonymous voter sessions), App Check,
  Hosting, the scheduled jobs and all callable names and contracts.

## 3. Data model mapping

Document IDs stay the same strings and become `_id`. Field names and types stay the same: timestamps become
BSON `Date`, and money stays integer kobo (`NumberInt`/`NumberLong`, never floating point).

| Today | MongoDB |
|---|---|
| `unique_keys/competitionSlug:*` | unique index `competitions {slug: 1}` |
| `contestantNumber:{cid}:{n}`, `contestantSlug:*` | unique indexes `contestants {competitionId: 1, contestantNumber: 1}` and `{competitionId: 1, slug: 1}` |
| `payRef:*` | unique index `voting_submissions {paymentReference: 1}` |
| `bankRef:*` (one *live* submission per transfer) | partial unique index on `voting_submissions {bankTransactionRefNormalized: 1}` limited to live statuses. **Verify on the chosen MongoDB version** that `$in` is allowed in `partialFilterExpression`; if not, keep a `locks` collection with a unique `_id`, exactly as today |
| `approvedBankRef:*` (permanent) | unique index `transactions {bankTransactionRefNormalized: 1}`. Transactions are never deleted, so a transfer can be approved once, ever |
| `vote_records` deterministic IDs (`approval_{id}`, `reversal_{id}`, `adjust_{requestId}`) | same `_id`s; `insertOne` fails with duplicate-key error `11000` on a repeat, which is treated as "already applied" |
| Ledger immutability (rules: no client writes) | **stronger:** a custom database role with only `find` and `insert` on `vote_records` and `audit_logs`, so even a bug cannot update or delete entries |
| `competition_stats`, `approvedVoteTotal` increments | `$inc` inside the same transaction |
| `rate_limits` + TTL policy | `findOneAndUpdate` with `$inc` and upsert, plus a TTL index on `expiresAt` |
| Firestore `count()`/`sum()` from the browser | `countDocuments` / aggregation pipelines behind admin endpoints |

Indexes are created by a versioned script (`functions/scripts/mongo-indexes.js`) run on deploy. This replaces
`firestore.indexes.json`.

## 4. Transactions and concurrency

Firestore transactions become `session.withTransaction()` with `readConcern: snapshot`,
`writeConcern: majority`. The driver retries `TransientTransactionError` and
`UnknownTransactionCommitResult`, which replaces today's `runTx` contention retries.

The approval algorithm, its order of checks and its idempotency rules stay exactly as specified in
`ARCHITECTURE.md` §4. Two differences need care:

- Firestore locks documents that a transaction *reads*. MongoDB only detects conflicts on documents it
  *writes*. A check like "is this submission still `PENDING`?" must therefore be written as a conditional
  update (`updateOne({_id, status: {$in: ['PENDING','FLAGGED']}}, …)` and abort if `matchedCount === 0`),
  not as a read followed by a write. **This is the highest-risk part of the port.** The existing concurrency
  tests (parallel approvals, racing approve/reject, shared bank reference, parallel reversals and
  adjustments) must pass unchanged against a real replica set.
- Unique indexes replace lock documents, so duplicate-key errors must be mapped to the same `already-exists`
  responses and `details.field` values the UI uses today.

## 5. Replacing browser reads with endpoints

Two new groups of callables, all checking the Firebase ID token and App Check:

- **Public read API** (anonymous allowed): platform settings, published competitions (list and by slug),
  public contestants (by competition, by slug), homepage statistics. Results are shaped by the same
  visibility rules as `projection.js`. These are good candidates for HTTPS functions behind a Hosting
  rewrite with `Cache-Control: s-maxage=30`, so traffic spikes hit the CDN rather than the database.
- **Admin read API:** paginated, filtered lists for competitions, contestants, submissions, the payment queue,
  transactions, the ledger, bank accounts, admins and audit logs, plus dashboard KPIs and chart series.
  Every endpoint applies `ctx.can(permission)` and `ctx.inScope(competitionId)` to the *query*, not just the
  result (scoped admins get `competitionId: {$in: competitionIds}` added on the server). Voter personal data
  is returned only to roles that can read submissions.

The browser code keeps its current structure. The `getDocs`/`getCountFromServer` calls in the 11 files
listed above become `callFn('…')` calls with cursor-based pagination.

`firestore.rules` and its 23 tests are retired. They are replaced by an **authorisation test suite** that
calls every read endpoint as an anonymous user, a voter, each admin role, a suspended admin, an admin without
MFA, and an out-of-scope admin, asserting the same allow/deny matrix the rules tests assert today.

## 6. Storage

Storage rules can no longer look up Firestore. Instead:

- **Public images** (competition branding, contestant photos): public read in rules, no client writes. Admins
  get a V4 signed upload URL from a function that checks permission and scope, and fixes the path, content
  type and maximum size (`x-goog-content-length-range`).
- **Receipts:** no client read or write in rules. The voter session that owns the submission gets a
  single-use signed upload URL while the submission is `AWAITING_PAYMENT`. Verifiers get short-lived signed
  read URLs from the review endpoint.
- The server still re-validates every uploaded file (type, size, path), as it does today.

## 7. Delivery plan

There is no production data yet (the platform has never been deployed), so **no data migration is needed**.
Only the development seed script has to change.

| Step | Work | Exit criteria |
|---|---|---|
| M1 Foundations | MongoDB driver, connection module, Secret Manager wiring, index script, local replica-set test harness, repository helpers, error mapping | Connection and index tests pass; harness runs in CI |
| M2 Backend port | Port the 14 backend files (admins, settings, competitions, contestants, bank accounts, voting, payments, audit, rate limits, projections, lifecycle) | All 66 integration tests pass unchanged against MongoDB, **including every concurrency and idempotency test** |
| M3 Read API | Public and admin read endpoints; authorisation test suite replacing the rules tests | Allow/deny matrix test suite passes |
| M4 Frontend switch | 11 browser files move from Firestore reads to endpoints; remove the Firestore SDK from the browser bundle | All 21 browser tests pass; the mobile and console-error crawl is clean |
| M5 Storage | Signed upload and read URLs; new `storage.rules` | Upload tests for branding, photos and receipts pass, including the denials |
| M6 Staging | Deploy to a staging Firebase project + Atlas cluster with the chosen network option; run concurrency and load tests over the real network; cold-start and connection-count check | Results recorded; deployment docs updated |

The Phase 4 audit findings (stuck submissions after a competition is completed, the spoofable IP rate limit,
mobile overflow) are independent of the database and can be fixed before or during M2.

## 8. Trade-offs

**Gains:** real unique indexes instead of lock documents; aggregation pipelines for reports (Phase 5);
database-level immutability for the ledger and audit log; easier ad-hoc querying and exports; no
per-document-read pricing.

**Costs and risks:**
- Firestore security rules were a second line of defence behind the functions; afterwards every read relies
  on server code alone, so the authorisation tests become critical.
- An extra service to run and pay for: an Atlas cluster, plus the VPC connector and NAT for private
  networking.
- Cold starts get slower (opening a TLS connection to Atlas adds a few hundred milliseconds to the first
  request on each new instance).
- Connection limits must be managed as traffic scales.
- The Firestore emulator no longer covers the data layer. Tests need a local MongoDB replica set
  (`mongodb-memory-server` or a container). **In this cloud development environment, the MongoDB binary
  download host is not on the network allowlist**, so it has to be allowed (or an image pulled from Docker
  Hub) before M1 can be tested here.

## 9. Decisions needed before starting

1. **Why MongoDB?** If the need is reporting, analytics or an existing company database, a smaller option is
   to keep Firestore for the live platform and export approved transactions and ledger entries to MongoDB
   (a scheduled sync). That is roughly one milestone instead of six.
2. **Atlas tier and budget** for production and staging.
3. **Network option:** VPC connector + NAT (recommended), Private Service Connect, or open access list (staging
   only).
4. **Where the API runs:** stay on Cloud Functions (recommended; smallest change) or move to a long-running
   Node server (for example Cloud Run with Express), which handles database connection pooling better under
   sustained load.
