# Production-readiness audit

Date: 24 December 2026. Scope: every public and admin workflow, all Cloud Functions, Firestore and Storage
rules, payment idempotency and concurrency, mobile layout, deployment documentation.

Everything below was tested **locally on the Firebase Emulator Suite** (project `demo-votearena`) in a
Linux container with Chromium. Nothing has yet been deployed to or tested on a real Firebase project.

## Result

| Area | Status |
| --- | --- |
| Automated tests | 153 passing: 41 unit, 91 rules + integration (emulators), 21 browser end-to-end |
| Page crawl | 101 page views (12 public pages + 9 admin pages × 3 roles × phone/tablet/desktop): no JavaScript errors, no Content-Security-Policy violations, no sideways scrolling. The only errors are the deliberate 404 on the not-found page. |
| Critical bugs | 1 found and fixed (payment proof accepted for closed competitions) |
| Other issues | 4 fixed, 1 accepted as low risk (below) |

## Issues found and fixed

1. **Payment proof could be submitted after a competition was completed or archived (high).**
   `votingSubmitPayment` only checked the competition's grace period. A voter holding an unpaid
   reference could still submit proof after an admin completed the competition. The submission then
   became PENDING, approval refuses it on completed competitions, and it stayed stuck. Proof was also
   accepted after the reference's own 48-hour `paymentDueBy` until the periodic sweep expired it.
   *Fix:* submitting proof is refused for COMPLETED or ARCHIVED competitions and after `paymentDueBy`,
   inside the same transaction. No bank-reference lock is taken.
   *Tests:* two new integration tests.

2. **Receipt uploads allowed while a submission was PENDING (medium).** After proof was submitted, the
   voter session could keep adding files to the receipt folder of a submission under review.
   *Fix:* `storage.rules` allows a receipt upload only while the submission is AWAITING_PAYMENT. The
   site uploads before it submits, so the voting flow is unchanged.
   *Test:* storage rules test.

3. **Per-IP rate limit could be bypassed (medium).** The client IP was read as Express `req.ip`, which
   with `trust proxy` is the leftmost `X-Forwarded-For` entry. The caller controls that entry, so a bot
   could rotate it.
   *Fix:* the IP is taken counting `TRUSTED_PROXY_HOPS` (default 1) entries from the right.
   *Tests:* unit test. Behaviour on Google's infrastructure must still be confirmed with the staging check
   in [DEPLOYMENT.md](DEPLOYMENT.md#verify-the-per-ip-rate-limit).

4. **Layout overflow on phones (low).** Found by the crawl:
   - Competition and contestant pages scrolled sideways: the `g-5` gutter is wider than the phone padding.
   - Admin tables widened the whole page: their hidden screen-reader labels escaped the scroll area.
   - The "Add contestant" header button overflowed.
   - Activity-feed text did not truncate, because `min-w-0` is not a Bootstrap class.
   - The "Profile" button was clipped on contestant cards.

   *Fix:* CSS and markup changes. Re-crawled: zero overflow.

5. **Local login failures (`npm run dev`).** Saved emulator data could hold admin records without
   their sign-in accounts. *Fix:* every start checks and repairs the three demo accounts (commit
   `33bf1bc`).

## Accepted, not changed

- **Public competition documents include `createdBy` (an admin's user ID) and `bankAccountId`.** Both
  are opaque IDs. Neither gives access to anything, since admin records and bank accounts are only
  readable by authorised admins, and voters see the account details anyway. Removing them means moving
  them to a private document and changing the services and admin pages that read them. Recommended
  later, not a launch blocker.

## Verified

- **Payments:**
  - Only approved payments create votes.
  - Amounts are always computed on the server.
  - Each bank transaction reference can be used once, even under concurrent submissions.
  - Concurrent and repeated approvals credit votes exactly once, with deterministic ledger IDs.
  - Reversals and adjustments are recorded in the ledger, and reconciliation matches the totals.
  - Audit entries are written for every admin action.
  - Covered by 19 integration, 6 browser and 7 unit tests.
- **Roles:**
  - Super Admin, Verification Admin and Competition Manager can each do only what their role and
    assigned competitions allow, enforced by the server and the rules, not just hidden in the page.
  - Voters' personal details never appear in public responses (tested).
- **Rules:** Firestore and Storage rules deny everything not explicitly allowed (23 rules tests).
- **Secrets:** no keys, `.env` files, build output or installed packages in the repository.

## Not verified (needs a real deployment)

- Deployment to `votearena-5962c` and the production checklist in [DEPLOYMENT.md](DEPLOYMENT.md).
- App Check with reCAPTCHA Enterprise, and enforcement.
- TOTP multi-factor sign-in for admins (the Auth emulator does not support TOTP).
- Password-reset and admin set-up emails sent by Firebase.
- Per-IP rate limiting behind Google's front end (staging check above).
- Scheduled functions running on Cloud Scheduler (lifecycle sweep, daily ledger reconciliation).
- Backups and restore ([BACKUP.md](BACKUP.md)).
- Running locally on Windows (instructions are documented; tested only on Linux).
- Real phones and browsers other than Chromium (phone sizes were emulated).
