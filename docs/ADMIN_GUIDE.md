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
two-step verification, and whether payments go to one central bank account or one per competition.
Changing the MFA policy updates every administrator immediately.

## Recovering access

- Forgotten password: *Forgot password?* on the sign-in page, or ask a Super Administrator for a setup link.
- Lost authenticator: a Super Administrator can remove the second factor in the Firebase console
  (Authentication → user → Multi-factor) after verifying the person's identity; the person then enrols
  again.
- All Super Administrators locked out: an operator runs the bootstrap script with `--force`.
