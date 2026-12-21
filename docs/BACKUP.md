# Database backup and restore

Votes, payments and the ledger are financial records. Configure **all** of the following in production.

## 1. Point-in-time recovery (PITR)

Keeps a 7-day, per-minute history of every document.

```bash
gcloud firestore databases update --database='(default)' --enable-pitr --project votearena-prod
```

Read a past version (e.g. to investigate a dispute) with a read-time in the Admin SDK, or restore with
`gcloud firestore databases restore` (below).

## 2. Scheduled backups

```bash
# daily, kept 14 weeks
gcloud firestore backups schedules create --database='(default)' \
  --recurrence=daily --retention=14w --project votearena-prod
# weekly on Sunday, kept 14 weeks (the maximum retention; use exports below for longer-term copies)
gcloud firestore backups schedules create --database='(default)' \
  --recurrence=weekly --day-of-week=SUN --retention=14w --project votearena-prod
gcloud firestore backups schedules list --database='(default)' --project votearena-prod
```

## 3. Long-term exports (archive)

Exports to a Cloud Storage bucket you control (enable Object Versioning and a retention policy on it):

```bash
gsutil mb -l EUROPE-WEST1 gs://votearena-prod-firestore-archive
gcloud firestore export gs://votearena-prod-firestore-archive/$(date +%F) --project votearena-prod
```

Run monthly and after each competition is completed (before archiving it). Cloud Scheduler + a Cloud
Run job or Workflows can automate this.

## 4. Restore

```bash
gcloud firestore backups list --project votearena-prod
# restore into a NEW database, inspect it, then switch or copy data back
gcloud firestore databases restore --source-backup=projects/votearena-prod/locations/eur3/backups/BACKUP_ID \
  --destination-database=restore-$(date +%Y%m%d) --project votearena-prod
# from an export
gcloud firestore import gs://votearena-prod-firestore-archive/2027-01-31 --project votearena-prod
```

Always restore into a separate database first. After any restore, run the ledger reconciliation
(Phase 5) to confirm contestant totals match `vote_records`.

## 5. Storage

Contestant photos and receipts live in Cloud Storage. Enable Object Versioning on the default bucket and,
for receipts, a retention policy matching your financial record-keeping obligations.

## 6. Test your backups

Quarterly: restore the latest backup into a scratch database and verify document counts for
`voting_submissions`, `transactions` and `vote_records`.
