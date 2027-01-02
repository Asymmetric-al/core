# Operations Alerts

`scripts/ops/operational-alerts.mts` looks for stuck or lost work and mails two
named people. It runs outside the applications, so it still works when they do
not. It only reads the database.

**It is not switched on.** Nothing schedules it, nobody is named, and it refuses
every address that is not on this machine: database, applications, stores and
mail service. The tests send to a capture server on this machine. Before a hosted
use, the owner names both people and approves the access, and the address checks
in `config.mts`, `channel.mts` and `collect.mts` change in a reviewed pull request.

## What it watches

| Name in the mail                       | It reports                                                                                                                                                                                                                            |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gift_not_staged`                      | A completed gift that after 30 minutes is neither waiting for review nor posted                                                                                                                                                       |
| `refund_uncertain`                     | A refund request that is parked, dead or 90 minutes overdue; an old unfinished refund attempt; an open refund case                                                                                                                    |
| `provider_uncertain`                   | The same for other requests to the payment provider, monthly gifts included, and every other open payment case                                                                                                                        |
| `payment_events_stuck`                 | A provider message that is dead, stopped, 90 minutes overdue, or waiting for more than a day                                                                                                                                          |
| `mail_uncertain`                       | A message may already have been sent and needs a delivery check                                                                                                                                                                       |
| `jobs_overdue`                         | After 90 minutes, delayed handoffs, imports, sealed or submitting mail, stalled PDF batches, overdue or absent receipt files, file removals, field-account gifts or media purges. Also a settlement account last read over a day ago. |
| `jobs_failed`                          | A handoff that gave up, a failed receipt PDF or PDF batch, a failed last media purge, or settlement failures lasting over a day for a connected account of an active organization.                                                    |
| `publication_failed`                   | A publication that expired unfinished, with no later success for the same page or menu                                                                                                                                                |
| `journal_unwritten`                    | A decision that has waited an hour for its copy outside the database                                                                                                                                                                  |
| `schema_mismatch`                      | The database is not at the migration head the release job recorded                                                                                                                                                                    |
| `app_mismatch`                         | An application's `/api/health/migrations` says `behind`, or gives no clear answer                                                                                                                                                     |
| `stored_copy_old`                      | The newest manifest of the [second copy](./scale-observability-reliability.md#the-second-copy-of-stored-files) is too old                                                                                                             |
| `outside_journal_old`                  | The [outside journal](./scale-observability-reliability.md#the-outside-journal) is complete to a time too long ago                                                                                                                    |
| `database_backup_failed`               | The last recorded backup failed, is too old, or is missing                                                                                                                                                                            |
| `stored_file_copy_failed`              | The same for the copy of stored files                                                                                                                                                                                                 |
| `outside_journal_write_failed`         | The same for the journal's write                                                                                                                                                                                                      |
| `restore_rehearsal_failed`             | The same for the restore rehearsal                                                                                                                                                                                                    |
| `alerts_to_responsible`, `…_to_backup` | Mail to that person bounced, was refused, stayed unconfirmed for 30 minutes, or was never confirmed                                                                                                                                   |

For a half-hourly schedule, 90 minutes covers about three missed runs.
The hourly settlement schedule has a one-day threshold.

**What cannot be checked counts as a problem.** A database that does not answer,
a query that fails, an unreadable manifest, a time in the future, an application
that answers something unexpected: each is told as "could not be checked". It
never closes an open problem.

A mail holds the name of the problem, how many records and organizations, since
when, and the next step. It holds no donor, amount, record ID, organization,
address or error text. The state on disk holds the same, with the two addresses
as digests.

## Setting it up

Install `flock` from util-linux. Put the state directory on persistent local
Linux storage. Use the same directory for every run on this machine. Do not
replace it during a run. The operating system releases its lock if the process
dies or the machine restarts.

Keep the configuration outside the repository: it names people. It holds the
names of variables, never a key.

```json
{
  "version": 1,
  "environment": "rehearsal",
  "responsible": { "name": "…", "email": "first@example.test" },
  "backup": { "name": "…", "email": "second@example.test" },
  "stateDirectory": "/var/lib/core-alerts",
  "channel": {
    "endpoint": "http://127.0.0.1:8025",
    "keyEnv": "ALERT_MAIL_KEY",
    "from": "alerts@example.test"
  },
  "database": { "urlEnv": "ALERT_DATABASE_URL" },
  "apps": {
    "admin": "http://127.0.0.1:3000",
    "donor": "http://127.0.0.1:3001",
    "missionary": "http://127.0.0.1:3002"
  },
  "storedCopy": {
    "endpoint": "http://127.0.0.1:54321/storage/v1/s3",
    "region": "local",
    "bucket": "second-copy",
    "keyIdEnv": "COPY_KEY_ID",
    "keyEnv": "COPY_KEY",
    "maxAgeMinutes": 1560
  },
  "journal": { "off": "The owner has not chosen a store yet" },
  "jobs": {
    "database_backup": { "maxAgeMinutes": 1560 },
    "stored_file_copy": { "maxAgeMinutes": 1560 },
    "outside_journal_write": { "off": "The owner has not chosen a store yet" },
    "restore_rehearsal": { "maxAgeMinutes": 50400 }
  }
}
```

- **Two different people are required.** The script refuses to run without both.
- A source is set up or switched off with a reason. Every report lists what is
  not watched. Turning off the check of the outside journal store still leaves
  the database check for unwritten decisions running.
- `stateDirectory` must survive a restart, and each environment needs its own. It
  remembers who was told what, so a job runner with a fresh disk cannot host it.
- `remindAfterHours` is 24 unless you set it.
- The monitor uses Resend's `/emails` endpoint. Resend keeps
  [idempotency keys](https://resend.com/docs/dashboard/emails/idempotency-keys)
  for 24 hours. A later retry can send a duplicate. Keep `channel.from` stable
  while messages are pending so a retry sends the same request.
- The database login must see every record: a superuser or a role that bypasses
  row security. A narrower read-only role does not exist yet.

Then prove that both people get mail, and ask each of them whether they read it:

```bash
node scripts/ops/operational-alerts.mts confirm --config /etc/core-alerts.json
```

Run `confirm` before the first check, whenever an address or person changes,
after recovering from lost state, and every three months. Check both results.
Each result belongs to this test. A previous delivery cannot confirm it.

## Running it

```bash
node scripts/ops/operational-alerts.mts check --config FILE            # shows, sends nothing
node scripts/ops/operational-alerts.mts check --config FILE --apply    # tells both people
node scripts/ops/operational-alerts.mts list --config FILE --check refund_uncertain
node scripts/ops/operational-alerts.mts status --config FILE --max-age-minutes 45
```

| `check` ends with | Meaning                                                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------- |
| 0                 | All is well                                                                                       |
| 1                 | A problem is open, all due alerts were sent and delivery is confirmed for at least one person     |
| 2                 | A due alert is unsent, neither contact has confirmed delivery, or the script failed. **Act now.** |

Both people get an alert when a problem opens, when its size doubles and
when a check that failed to run confirms a problem. They get reminders daily
by default. Two consecutive clear results trigger recovery notices. If a
reminder bounces, anyone who received the earlier alert still gets a recovery
notice once their mailbox can receive mail again. The monitor tracks pending
alerts from separate occurrences independently. A late delivery still gets
its recovery even if an earlier alert failed.

The `confirm` command sends only its two test messages. The next check compares
queued mail with current findings. If a problem returns, it holds the recovery.
What happens to the rest of that message depends on the previous send.

- If the message never went out or the provider rejected it, the monitor
  rebuilds the notices still needed. Dropping that unsent message creates no
  recovery duty.
- If the answer was lost or unclear, the monitor never resends an obsolete
  message. It sends a fresh alert for open problems and still sends a recovery
  for an opening that might have arrived. A contact may see a duplicate or a
  recovery without the original alert. Check the history with the contact.

Keep the state directory when updating. The new monitor can read earlier
state. Older versions may reject queued messages and outstanding recoveries.
To roll back with either present,
stop the job, preserve the state separately and use a new empty directory
for the old monitor. Confirm both contacts again and reconcile missed
notices with them before resuming the schedule.

A bounced message does not count as delivered. New alerts to that address
wait an hour from the failed attempt. The next check after that hour sends
open problems again, and recovery notices that did not arrive. A missed
recovery notice goes only to the person who missed it, and waits while the
problem is open again. To retry sooner, repair the mailbox and run `confirm`,
then `check --apply`. A contact without a confirmed delivery, with a later
failure or with mail unconfirmed for over 30 minutes cannot establish health.
After three days without confirmation, the monitor starts another attempt.
An opening with an uncertain outcome still gets a recovery.
Check again after delivery. A new send alone cannot restore contact health.

Each run stops starting delivery lookups after two minutes, so a slow mail
service cannot hold back the checks and new alerts. Messages it did not reach
stay pending and come first in the next run.

`list` prints organization and record IDs for the person at the keyboard. Do not
paste them into a public issue.

### Schedule

Run `check --apply` every 15 minutes. Run `status` from **another machine or
scheduler**, and let that one report a failure in its own way: an alert that
depends on the thing that broke tells nobody. These units are an example and are
not installed:

```ini
# core-alerts.service
[Service]
Type=oneshot
WorkingDirectory=/srv/core
EnvironmentFile=/etc/core-alerts.env
ExecStart=/usr/bin/node scripts/ops/operational-alerts.mts check --config /etc/core-alerts.json --apply
SuccessExitStatus=1
TimeoutStartSec=10min

# core-alerts.timer
[Timer]
OnCalendar=*:0/15
Persistent=true

[Install]
WantedBy=timers.target
```

Each scheduled backup, copy, journal write and rehearsal records its own result.
In its systemd unit:

```ini
ExecStopPost=/usr/bin/node /srv/core/scripts/ops/operational-alerts.mts record --config /etc/core-alerts.json --job stored_file_copy --result ${SERVICE_RESULT}
```

Only `success` counts as success. Record a backup only after the job has checked
that the file is complete. In the unit of `stored-file-copy.mts copy`, pass
`--apply`: without it the command succeeds and copies nothing.

## What to do

The responsible person acts. If nobody has answered within an hour, or at once
for the money problems, the backup person does. Start with `list`. Fix the
cause, not the row: **never edit a money, journal or migration table by hand.**

### gift_not_staged

Money may have been collected with nothing for staff to review. Check in Inngest
that `money-schedule` runs, then `payment_events_stuck` for the same organization.
Do not enter the gift by hand: when the work resumes there would be two. If the
schedule is healthy and the gift stays, hand the record ID to an engineer.

### refund_uncertain

The refund may have happened. Do not send another. Look the payment up in the
provider's dashboard, then settle the item in the organization's Contributions
under the stopped provider work, as what the provider shows.

### provider_uncertain

Same rule: look first, never repeat. A parked request or an open case is settled
in Contributions. An overdue request points at `money-schedule` in Inngest. For a
monthly gift, check the subscription at the provider too.

### payment_events_stuck

Check that `money-schedule` runs and does not end with a failure. Stopped messages
about payments, refunds and disputes are settled in Contributions. After repair, the
schedule takes the overdue ones by itself.

### mail_uncertain

Use the log ID from `list` to match the attempt to the provider's delivery
record. Keep recipients and message contents out of alerts. Do not send the
message again while the result is uncertain. Record the decision and the
provider evidence in the restricted incident record. If the original row
stays unknown after resolution, use its ID with `mail_uncertain` in `settled`
and give the incident reference as the reason.

### jobs_overdue

Look in Inngest at `workflow-dispatch-recovery-scan`, `import-schedule`,
`mail-schedule`, `receipt-file-schedule`, `settlement-schedule`, `file-cleanup` and
`media-purge`. When
many are late at once, check the schedules and their keys. For a PDF batch,
check the latest job progress and the renderer before restarting work.
A recent job update keeps its parent batch out of this warning.

For a receipt, the record ID identifies the receipt file or, if it was never
created, the `gift_receipt_facts` row. The monitor checks the first 300
candidates in detail. Additional candidates count as due and the total can
overstate a large backlog. Verify the rendering and settlement switches when
a schedule has been deliberately paused.

### jobs_failed

For `render_failed` repair the renderer. For `template_unknown` first deploy
the missing layout. An engineer can then follow the documented reset in
`20261228010000_wp8b_3_p4a_receipt_files.sql`. Only reset the rendering work.
Preserve the gift, receipt facts and financial history.

For a failed PDF batch, check which documents already exist before restarting
the unfinished work. Check the batch totals once the replacement completes.

A handoff that gave up is not tried again. Find the cause, then have the work
started again from the product. A dead handoff keeps its row, so once the work is
done another way, or is no longer needed, enter it in the configuration:

```json
"settled": [{ "check": "jobs_failed", "record": "RECORD-ID", "reason": "Sent again on 4 January" }]
```

Only `jobs_failed`, `publication_failed` and `mail_uncertain` accept these entries.
Financial discrepancies require reconciliation.

### publication_failed

Visitors still see the earlier version. Ask the organization's editor to open the
page or menu, read what Web Studio says, and publish again: a later success closes
the problem. If they gave the publication up, enter it under `settled`.

### journal_unwritten, outside_journal_old and outside_journal_write_failed

Until this is repaired, a restore can bring back something a donor or an
organization ended. Run the journal's `write` and read its answer. **If it refuses
because the store expects a restore, or names another writer, stop** and follow
[the outside journal](./scale-observability-reliability.md#the-outside-journal).
Never use `--take-over` to silence an alert.

### stored_copy_old and stored_file_copy_failed

Run `check` of the [second copy](./scale-observability-reliability.md#running-it),
then `copy --apply`. If it says that the primary lost a file, restore that file
first. Do not delete anything in the second store.

### database_backup_failed

Make a backup now and check it. Then repair the schedule. Until then, hold
releases that carry a migration.

### restore_rehearsal_failed

Run [the rehearsal](./scale-observability-reliability.md#backup-and-restore-proof)
and repair what it names. A backup that was never restored is not proof.

### schema_mismatch and app_mismatch

Stop further releases and read [the release job](./release-job.md). `app_mismatch`
with `behind` means that an application expects a migration its database lacks:
finish the migration, or return to the last good deployment. During a release the
database is briefly ahead of the recorded head. An alert that closes with the
release needs nothing more.

### alerts_to_responsible and alerts_to_backup

You may be the only one who knows. Tell the other person directly, correct the
address, and run `confirm`.

### The alerts themselves do not work

`status` or `check` ended with 2. Tell both people yourself, then look:

- **The mail service refused or did not answer.** Repair it and run `check --apply`
  again: the alerts were kept.
- **The state is damaged.** Keep a copy, remove the file that the message names, and
  run `confirm`. Open problems are told again.
- **"Another run is under way."** Look for the live process holding the directory lock.
  A dead process needs no cleanup. A legacy `lock` file has no effect.

## Proof on this machine

```bash
bun x vitest run tests/unit/scripts/operational-alerts.test.ts
TENANT_GUARD_IT_ADMIN_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/asymmetrical_test \
  bun x vitest run tests/unit/acceptance/issue-2683/operational-alerts.realstack.acceptance.test.ts
```

The second one works in a copy of a migrated database and removes it. It plants each
database problem, reads both captured mails, repairs the cause and reads the
recovery.

## What it does not tell

- A receipt on hold because the renderer is not configured needs a separate
  configuration check, even if the rendering switch is on.
- Unsealed pending mail, incomplete receipt reissues, partially completed PDF
  batches and settlement accounts with no previous read need separate review.

- A person may have paused an import to check its contents. Staff follow up on
  paused and stopped imports in the product.
- Gifts in the format used before gifts were reviewed (`legacy_header`). No command
  writes it any more.
- A failure that left no trace in Core and has no recorded job. Inngest and Sentry
  show failed runs of the schedules.
- That a person has read the mail. The service confirms only its delivery.
