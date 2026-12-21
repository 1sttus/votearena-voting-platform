# Administrator guide

## Creating the first Super Administrator

There is deliberately no web page or HTTP endpoint that can create the first administrator. An operator
with Google Cloud access runs the bootstrap script with the Admin SDK:

```bash
gcloud auth application-default login          # or GOOGLE_APPLICATION_CREDENTIALS=/secure/path/key.json
node functions/scripts/bootstrap-super-admin.js --project votearena-prod \
  --email you@example.com --name "Your Name"
```

- It creates the Auth account, the `admins/{uid}` record, default `platform_settings`, and an audit log
  entry, then prints a **one-time password-setup link**. Open it to set your password.
- To set the password directly instead, export `BOOTSTRAP_ADMIN_PASSWORD` (≥ 12 characters) for that
  one command. Never pass passwords as command-line arguments.
- By default, Super and Verification Administrators must use two-step verification. If TOTP MFA is not
  enabled on the project yet, add `--no-mfa-policy` and turn the requirement on later in
  **Platform Settings** (strongly recommended).
- It refuses to run when an active Super Administrator exists (use `--force` only for recovery).

Never keep a service-account key inside the repository folder.

## Signing in

1. Go to `/admin/login` and enter your email and password.
2. If your role requires two-step verification and you have not enrolled, you are taken to
   **Account Security**: choose *Set up authenticator app*, scan the QR code, enter the code, then sign in
   again. The QR code is generated in your browser; the secret is never sent to a third party.
3. Admin sessions end when the browser tab is closed.

## Roles

| Role | Can |
|---|---|
| **Super Administrator** | Everything: competitions, contestants, payments, vote adjustments, bank accounts, reports, administrators, settings, audit logs, final results. |
| **Verification Administrator** | For assigned competitions: view submissions and approve, reject or flag payments. |
| **Competition Manager** | For assigned competitions: edit competition details, manage contestants and images, view analytics. Cannot verify payments unless granted. |

The full permission matrix is in [ARCHITECTURE.md](ARCHITECTURE.md#3-permission-matrix).

## Managing administrators (Super Administrators)

**Administrators → New administrator**: enter name, email and role; tick the competitions they may access
(up to 30) and any additional permissions. Only these can be granted on top of a role: view/manage
contestants, view submissions, verify payments, competition analytics, financial reports. Platform powers
(administrators, settings, bank accounts, vote adjustments, audit logs, results) belong to Super
Administrators only.

After creation you get a one-time setup link. Send it privately (it expires after about an hour; use the
link button in the table to issue a new one).

- **Edit** changes name, role, scope and grants. A role change signs the person out of other sessions.
- **Suspend** (reason required) disables the account, revokes sessions and removes all access
  immediately. **Reactivate** restores it.
- You cannot change your own role or status, and the last active Super Administrator cannot be demoted or
  suspended — so the platform can never lock itself out.

Every one of these actions is recorded in the audit log with who did it and what changed.

## Platform settings

Public profile (name, tagline, support contacts shown on the public site), the roles that must use
two-step verification, whether payments go to one central bank account or one per competition, and
the platform payment account.
Changing the MFA policy updates every administrator immediately.

## Bank accounts (Super Administrators)

**Bank Accounts** holds the accounts voters pay into: bank name, the 10-digit account number and
the account name. Never enter online-banking usernames, passwords, PINs or tokens. Choose the
platform-wide account in **Platform Settings → Platform payment account**. Competitions cannot be voted
on until an active account resolves for them. Each vote submission keeps a copy of the account it was
shown, so editing or deactivating an account never changes instructions already given to voters.

## Competitions

1. **Competitions → New competition.** Fill in the title (the public URL is generated from it unless
   you set one), the description, the voting start and end in your local time, and the grace period.
   The grace period lets voters who already have a reference submit payment proof after voting
   ends. Also set the price per vote in naira, the minimum and maximum votes per order, how results
   are shown publicly, the categories, and the logo and banner. Images are resized in your browser
   before upload.
2. A new competition is a **Draft** and invisible to the public. Add contestants, then choose
   **Status → Publish**. If the start time has passed, voting opens immediately. Otherwise the
   competition shows as *Upcoming* with a countdown, and opens automatically. **Open voting now**
   starts it early.
3. Once voting has opened, the price, vote limits and start date are locked. The end date, texts,
   images and result visibility can still change.
4. **Close voting** stops new votes at once. **Mark completed** requires every submitted payment to be
   resolved. **Archive** makes it read-only. **Unpublish** is only possible before anyone has voted.
   Only drafts with no contestants can be deleted.

Result visibility: *Live leaderboard* (totals and ranks), *Live vote totals* or *Vote totals only*
(totals without ranks), *Hidden* (nothing until results are announced). Only verified votes are ever
counted.

## Contestants

**Contestants** → choose the competition → **Add contestant**. Numbers are unique within a
competition. If two contestants share a name, the second one's public URL gets `-2`. **Deactivate**
hides a contestant from the public and stops new votes while keeping existing votes. **Archive**
retires them. Contestants can only be deleted while they have no votes and no vote submissions.

Competition Managers can do all of this, and edit competition details, for the competitions assigned to
them. They cannot create, publish or close competitions or assign bank accounts.

## Voting submissions

**Voting Submissions** lists every vote request with its payment reference, voter, contestant, votes,
amount and status. The list can be filtered by competition and status. **View** shows the full
record, including the bank transaction reference and the uploaded receipt. Votes are never credited
from this screen. Pending payments link to the Payment Verification Centre.

Vote requests that receive no payment proof before their deadline (48 hours, or the end of the grace
period) are marked **Expired** automatically.

## Payment Verification Centre (Verification Administrators and Super Administrators)

**Payment Verification** shows the queue of submitted payment proofs, **oldest first**, for the
competitions you are assigned. Switch between **Pending** and **Flagged**.

1. Open your bank statement (internet banking, statement export or bank alert) for the account shown.
   VoteArena never connects to your bank and never asks for banking passwords.
2. **Review** a payment. Compare the amount, the bank transaction reference, the payer name and the
   receipt with the statement.
3. Tick the three checks, optionally add a note for the audit trail (e.g. the statement line), then
   **Approve & credit N votes**. Votes are added to the contestant immediately, and the public
   leaderboard updates.
4. If the transfer is not on the statement, **Reject** it with a reason. The voter sees the reason
   when they check their status. A rejected claim does not block the bank reference, so a genuine payer
   can still submit it.
5. If you are unsure (wrong amount, a name mismatch, waiting for the bank), **Flag** it with an
   internal note. Flagged payments leave the main queue, and voters still see “pending”. **Return to
   queue** puts them back.

The server enforces the safeguards, whatever the screen shows:

- The amount you confirm must equal the server-calculated amount. Approval is refused if the
  submission changed while you were looking at it.
- **A bank transaction reference can credit votes only once, ever.** A second claim on the same
  transfer is refused.
- Approving twice (a double click, a slow connection, two verifiers at once) credits the votes once.
  The second attempt reports that it was already approved.
- A payment cannot be approved after the competition is *Completed* or *Archived*, or if its proof
  arrived after the grace period.
- Every decision is recorded in the audit log with your account.

## Reversals, adjustments and reconciliation (Super Administrators)

These need the `votes.adjust` permission, which only Super Administrators have by default. Results
are locked once a competition is **Completed**.

- **Reverse a payment** (for example, the bank recalled the transfer): open the approved submission in
  **Voting Submissions** → **Reverse payment**, give a reason and type `REVERSE <payment reference>`.
  The votes are removed and the transaction is marked reversed. The original approval stays in the
  vote ledger next to a new negative entry, and the bank reference can never be used again.
- **Adjust votes** (documented corrections only, e.g. an offline payment the board approved):
  **Contestants** → the ± button → add or remove a number of votes, give a reason and type `ADJUST`.
  A total cannot go below zero. Pressing the button twice applies the adjustment once.
- **Vote history** (the clock button, also available to verifiers) lists every ledger entry for a
  contestant: approvals, reversals and adjustments, with who made them and why.
- **Reconcile votes** (needs `reports.competition`) checks that the ledger adds up to every stored
  total and to the competition statistics. The same check runs automatically every night. A mismatch
  is logged and audited. Treat the ledger as correct and contact the platform owner before
  adjusting anything.

## Recovering access

- Forgotten password: *Forgot password?* on the sign-in page, or ask a Super Administrator for a setup link.
- Lost authenticator: a Super Administrator can remove the second factor in the Firebase console
  (Authentication → user → Multi-factor) after verifying the person's identity; the person then enrols
  again.
- All Super Administrators locked out: an operator runs the bootstrap script with `--force`.
