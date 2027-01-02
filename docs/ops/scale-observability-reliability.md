# Scale, Observability, And Reliability Runbook

## Triggers

Use this runbook when a release changes production readiness, Sentry release
wiring, `/api/health`, backup/restore proof, Vercel deployment controls, or
Phase 11 reliability evidence.

Use it before shipping changes to `admin`, `donor`, or `missionary` that affect:

- Sentry runtime reporting or build-time source map upload.
- Release-health metadata exposed by `/api/health`.
- Vercel production readiness or ignored-build behavior.
- Backup/restore proof for database-owned operational data.
- Optional v2 providers, only after the owner explicitly selects the provider,
  scopes, secrets, rollback owner, and smoke-test path.

## Workflow Steps

1. Read the current phase handoff and relevant prior evidence before changing
   reliability surfaces.
2. Verify environment variable names by environment without printing values:
   `bun run verify:vercel-env-inventory`.
3. Prove Sentry release and source map behavior without printing token values:
   `bun run verify:sentry-release`.
4. Prove database backup/restore against disposable isolated targets:
   `bun run verify:backup-restore`. For Core's own schema, give it a migrated
   database ([below](#backup-and-restore-proof)).
5. Run the standard repo gate and production readiness gate listed in
   [docs/ci.md](../ci.md) and [docs/ops/deploy-checklist.md](./deploy-checklist.md).
6. Record the command results, target commit, and any blocked provider proof in
   a dated file under `docs/ops/phase-evidence/`.

## Runtime Health Contract

Each app exposes the shared health contract through
`@asym/api/health/app`:

- `GET /api/health` on `admin`, `donor`, and `missionary`.
- `status`: `ok` or `degraded`.
- `checks.supabase`: `ok` when the anonymous `profiles` read succeeds or the
  database refuses it with `42501` (no table grant). Both prove connectivity.
  Other errors return HTTP 503 with `status: degraded` and a sanitized summary.
- `observability.surface`: `admin`, `donor`, or `missionary`.
- `observability.release.commit`: first available release identifier from
  `VERCEL_GIT_COMMIT_SHA`, `SENTRY_RELEASE`, `GIT_SHA`, `GITHUB_SHA`, or
  `NEXT_PUBLIC_GIT_SHA`.
- `observability.release.ref`: first available ref from
  `VERCEL_GIT_COMMIT_REF`, `GIT_REF`, or `NEXT_PUBLIC_GIT_REF`.
- `observability.release.environment`: first available environment from
  `VERCEL_TARGET_ENV` or `VERCEL_ENV`.
- `observability.release.runtime`: first available runtime from `NEXT_RUNTIME`
  or `NODE_ENV`.
- `observability.supabaseLatencyMs`: Supabase probe latency, or `null` when
  `SKIP_ENV_VALIDATION=1` intentionally bypasses live env checks.

The production readiness verifier blocks when a health endpoint reports a
release commit that is neither `unknown` nor the target commit. Legacy
deployments with `unknown` continue to pass until redeployed with the Phase 11
health contract.

## Sentry Release And Source Maps

Runtime Sentry reporting and build-time source map upload are separate gates.

- `SENTRY_DSN` and `NEXT_PUBLIC_SENTRY_DSN` enable runtime reporting.
- `SENTRY_AUTH_TOKEN` is build-only and enables release creation plus source map
  upload through `withSentryConfig`.
- `SENTRY_AUTH_TOKEN` must never be printed, committed, or copied into evidence.
- When `SENTRY_AUTH_TOKEN` is absent, source map upload is disabled while release
  injection still uses the best available commit identifier.
- `SENTRY_ORG`, `SENTRY_PROJECT`, and `SENTRY_RELEASE` are optional build-time
  metadata overrides. Defaults remain `asymmetrical-4w` and
  `javascript-nextjs` unless the Sentry project changes.

Official references:

- [Sentry Next.js manual setup](https://docs.sentry.io/platforms/javascript/guides/nextjs/manual-setup/)
- [Vercel project configuration](https://vercel.com/docs/project-configuration)

## Backup And Restore Proof

`scripts/verify/backup-restore-proof.mjs` has two modes. Both use disposable
containers on this machine, and neither is the hosted rehearsal.

**Without arguments**, `bun run verify:backup-restore` starts two containers
from the pinned Postgres image, writes three probe rows to one, restores them
into the other with `pg_dump` and `pg_restore`, and compares the row count and
marker range. It shows that the tools work and nothing about Core's schema.

**With a database address**, it rehearses a restore of Core's own schema:

```bash
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/asymmetrical_test \
  bun run verify:backup-restore -- --database-url-env DATABASE_URL
```

It dumps that database, restores it into a new server with hosted's locale,
compares the two, removes the server and exits with a failure on any
difference. It compares:

- the schema fingerprint the release job uses
  (`scripts/release/schema-fingerprint.mjs`), here for every schema but
  Postgres's own, so the tables, triggers, row security and functions of `auth`
  and `storage` are in it;
- extensions, event triggers, the roles with their memberships and settings, and
  the grants and settings of the database itself;
- every migration in both ledgers, and names each head;
- the number of rows in every table, those in `auth` and `storage` included.

It also lists the custom roles that can log in and have no password on the
restored server. A dump carries no role password, so these are the ones the
runbook below resets.

The server that is dumped must not be newer than the pinned image (17.11). A
17.12 server keeps an internal setting on every column, `pg_attver`. The
`pg_dump` of 17.11 writes it into the dump, and a 17.11 server then stops with
`unrecognized parameter "pg_attver"`. The `pg_dump` of 17.12 leaves it out. So
take a real backup with tools of the server's own version or newer as well, and
raise the pinned images together with the hosted server.

A restore writes three things in other words, and the comparison reads only these
as equal:

- an access list that spells out the owner's default and one that is empty;
- an AND inside brackets directly within another AND, or an OR within an OR:
  `((a AND b) AND c)` and `(a AND b AND c)`. In Core's schema that is two check
  constraints and one trigger condition. Every other bracket and all quoted text
  must be identical, because moving a bracket can change who may read a row;
- the order of a policy's roles.

What it does not compare: the values in the rows, the position of sequences,
passwords, comments, the options of publications and collations, and rarer kinds
of object such as rules, extended statistics and foreign servers. Stored files
are not in a dump at all.

The database must be one that `scripts/verify/supabase-migrations.mjs` made on
the pinned Postgres image. The local Supabase stack has extensions the plain
image lacks. CI runs the rehearsal on its migrated and seeded database, and
shows that a missing table, a missing row and a missing migration each fail it
(`tests/unit/acceptance/issue-2683`, in one of the [`migrate-program` jobs](../ci.md#parallel-database-jobs)). CI's replay
applies the migration files itself and leaves the Supabase ledger empty, so
that test fills the ledger as a hosted push does.

An interrupted run removes its container and its dump, and reports no result. If
the process is killed outright, look for containers whose name starts with
`asym-rehearsal-` and for folders of that name in the temporary folder.

Rules:

- Never restore over production data.
- Never use a hosted connection string. The rehearsal refuses every address
  that is not on this machine.
- Keep proof output limited to container names, object and row counts, migration
  names, role names, the marker range, and whether production was touched.

## The Second Copy Of Stored Files

A database backup holds the rows about files and not the files.
`scripts/ops/stored-file-copy.mts` copies the files to a second store, checks
that copy, and puts it back. It runs outside the applications. It reads the
primary and keeps the second store over S3, and it restores through the Storage
API, because an S3 upload changes the spelling of a file's custom metadata.

**It is not switched on.** Nothing schedules it, no second store exists, and it
refuses every address that is not on this machine. A hosted copy needs a store
with another provider or in another project, because a second bucket in the same
project is lost with it. The tests use such a bucket only to prove the script.

| Bucket                 | What happens | Why                                                                                                               |
| ---------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------- |
| `cms-media`            | Copied       | Images of pages, updates, profiles and care notes. Unfinished uploads under `tmp/` are left out                   |
| `gift-files`           | Copied       | Issued receipts                                                                                                   |
| `private-files`        | Copied       | Evidence an organization keeps, such as bank statements. An upload nobody kept is left out                        |
| `email-assets`         | Copied       | Images in templates and sent mail. No row holds their digest, so this kind rests on the bucket's listing          |
| `core-imports`         | Left out     | People's data with a promised removal. A second copy would outlive that promise, and the file can be loaded again |
| `eve-replay-artifacts` | Left out     | Operators' own files, kept for a limited time                                                                     |
| `profiles`             | Left out     | Closed; its pictures moved to `cms-media`                                                                         |
| `document-uploads`     | Left out     | Closed; its images moved to `cms-media`                                                                           |

The list is `scripts/ops/stored-file-copy/kinds.mts`. A database with a bucket
the list does not name stops `copy` and `check`, and fails a test, until
somebody adds an entry with a reason.

### Running it

Every option that ends in `-env` names a variable that holds the value, so no
key is on the command line. For the local stack, `bun run supabase -- status`
shows the S3 address, region and keys.

```bash
bun run stored-files:copy copy --database-url-env DATABASE_URL \
  --source-endpoint http://127.0.0.1:54321/storage/v1/s3 --source-region local \
  --source-key-id-env SOURCE_KEY_ID --source-key-env SOURCE_KEY \
  --copy-endpoint http://127.0.0.1:54321/storage/v1/s3 --copy-region local \
  --copy-key-id-env COPY_KEY_ID --copy-key-env COPY_KEY \
  --copy-bucket second-copy --apply
```

- **`copy`** brings over what the second store lacks and writes a manifest. A
  file the last manifest proves, and that the second store still holds at that
  size, is not read again. Only one copy from a database runs at a time. The lock
  belongs to the database session, so use a direct connection, not a transaction
  pooler.
- **`check`** takes the same `--database-url-env` and `--copy-*` options and
  changes nothing. It compares the manifest with the database and with what the
  second store holds. `--bytes` also reads every file and compares its digest.
- **`restore`** takes no `--source-*`. The project that lost the files is
  `--target-url` (for the local stack `http://127.0.0.1:54321`), with its
  service key in the variable that `--target-service-key-env` names.
  `--database-url-env` names that same project's database, which `restore` only
  reads: a file whose purge it records is left out and counted. A database
  restored to a point before the purge does not know of it, so there the file
  comes back, and the purge job removes it again. The command puts back each file the Storage lacks, also where the database still has the file's
  row, and reads it again. A file whose bytes are there and whose custom metadata
  is gone gets its metadata back. A file whose bytes or metadata differ is named,
  left alone, and fails the run. The buckets must exist first. **Nothing else may
  write to the Storage or purge files while `restore --apply` runs.** It never
  overwrites a file created meanwhile where there was none, but where a row
  exists it has to replace what is under that key.

Without `--apply`, `copy` and `restore` write nothing and say what they would
do. Each command ends with a failure when something is wrong and names the
organization ID, the bucket and the key, never what is in a file. `copy` also
ends with a failure, although it wrote its manifest, when the primary has lost a
file that the second store still holds: put it back with `restore`. For a file
that no row names, which is every image in `email-assets`, only the first copy
after the loss says so. Core records no purge for that bucket, so the script
cannot tell a lost image from one deleted on purpose, and an alarm for a deleted
one would never end. The second store keeps the file, and `restore` puts it back
in both cases.

Ctrl+C stops a run after the files it is working on. A second one ends it at
once. A copy that loses its database session stops too. What it left in the
second store is in no manifest; the next copy uses, replaces or keeps it.

A file's bytes never change under its key. When a row or a listing gives another
size or digest than the last manifest, or two rows disagree about one key,
`copy` fails, names the key and keeps the earlier file.

A file that the last manifest names stays in every later manifest until a purge
is recorded, also when both stores have lost it. Each `copy` and `check` then
ends with a failure that names it, and so does `restore --apply`. When a row
still needs the file, `copy` writes no manifest at all.

A file's custom metadata is held to the same rule as its bytes. Core reads it: a
receipt without its `receiptProjection` is withheld from the donor. `copy` and
`check` fail when the primary's metadata is not what the last manifest holds;
`restore --apply` puts it back when it is missing.

The script follows no redirect and refuses a proxy on another machine.
`restore` keeps a file's content type and not its cache lifetime.

### What the manifest means

A manifest lists every copied file with its size, digest, content type and
custom metadata, and the time it is **complete to**. That time is the database's
own clock, taken before the first file is copied. Every file that a row
committed by then needs is in the second store and was proved there. Each
manifest is a new object under `manifests/`; `manifests/latest.json` names the
newest one and its digest, and is replaced once every file is proved. Old
manifests are not removed.

`manifests/latest.json` decides which manifest counts, not the exit status. A
run that fails or is stopped before it replaces that file leaves the previous
manifest the newest. Purged files are removed after that, so a run can also fail
with its new manifest in place. That manifest is complete for what it names, and
the next copy removes the rest.

A copy that loses its database session can still have its write of
`manifests/latest.json` under way, and that write can land after a newer copy's:
Supabase Storage (measured on storage-api v1.82.1) ignores `If-Match` and
`If-None-Match` on an S3 upload, so the script cannot prevent it.

A deleted image stays in the copy until `public.media_storage_generations` says
it is purged; the next copy then removes it. A file that is missing from a
listing is never a reason to remove anything. A deleted image whose file is
already gone from the primary is reported as a note.

Choose a restore point **no later than the manifest's time**, and every file the
restored rows need is in the copy, except those purged between that point and the
manifest: the copy drops them on purpose, and `check` against the restored
database names them. With a later restore point, the files of the
rows after that time are missing: `check` against the restored database names
each one.

## The Outside Journal

A restore brings back what somebody had already ended. The outside journal keeps
such decisions in a store outside the database, so that one command can apply
them again after a restore.

**It is off, and it is no protection yet.** The migration writes no record until
`start` turns the journal on, nothing schedules the script, and the script
refuses every address that is not on this machine. A hosted store and its
schedule wait for the owner's decision. Until then step 4 of
[a hosted restore](#restoring-a-hosted-database) stays hand work.

Whoever can write to the store can close an organization through the next replay,
because `replay` believes the store. So a hosted store needs a login of its own
for the one database that writes, record files that nobody can change once they are
there, and a person who reads the list of `replay` before `--apply`.

It holds twelve kinds of decision. The last column of the table in step 4 names what
stays hand work, a monthly gift that staff or the provider ended among them.

| Decision                               | Recorded when                                                                                   |
| -------------------------------------- | ----------------------------------------------------------------------------------------------- |
| An organization was closed             | `public.tenants.status` becomes `closed`                                                        |
| A donor stopped a monthly gift         | `public.recurring_groups.commitment_status` becomes `stop_pending` with `cancel_kind` = `donor` |
| A Support conversation was transferred | An authorized handover creates a private intake from Support                                    |
| A person was erased                    | `private.erased_parties` gets the Party, each merged record included                            |
| A login was closed for good            | `public.profiles.closed_at` is set, by its owner or by an erasure                               |
| An operator locked a login             | `private.login_locks` gets a row                                                                |
| Somebody's access ended                | A live row of `authz.memberships` ends, is deleted or changes its role                          |
| Tenant administration ended            | `is_tenant_admin` of a live membership becomes false                                            |
| An invitation was revoked              | An issued row of `public.membership_invitations` becomes `revoked`                              |
| A platform operator was removed        | The row leaves `authz.platform_operators`                                                       |
| A donor account moved, or moved back   | `private.donor_logins.moved_from` is set or cleared (two kinds)                                 |

Triggers write the record into `private.outside_journal_records` in the
transaction of the decision: the kind, the organization, one or two opaque ids and
the time. No name, address, reason or amount goes there or into the store. The rows stay in
the database for good. Never delete one by hand: `write` counts them, and refuses
a database that lacks one.

### Its commands

```bash
bun run outside-journal start --database-url-env NAME <store>
bun run outside-journal write --database-url-env NAME <store> [--keep-days N] [--take-over]
bun run outside-journal expect-restore <store>
bun run outside-journal resume-original --database-url-env NAME <store>
bun run outside-journal replay --database-url-env NAME <store> --receipt RECEIPT [--apply] [--older-backup] [--leave-out POSITIONS]
```

`<store>` is `--store-endpoint`, `--store-bucket`, `--store-key-id-env`,
`--store-key-env` and, when it is not `us-east-1`, `--store-region`. The database
login is `postgres`: no other role can reach the tables.

**Keep the last receipt.** `start`, `write` and `resume-original` print a line such
as `Receipt: 12:` with 64 hexadecimal digits: the last position, and a digest of
every decision up to it. Keep the newest one where neither the store nor the
database can change it, such as the log of the schedule. It is no secret.
`replay --apply` needs it, and refuses a store that ends earlier or in which a
decision was changed, even when the store agrees with itself. **Never take the
receipt from the store**: an old copy would then prove itself. An old receipt
proves only the decisions up to it, so if the newest is lost, a lost decision after
the one you have can't be seen. Then reconcile that interval by hand, and write
down that you did.

- **`start`** turns the journal on, once, with an empty bucket. It first waits for
  the decisions under way, at most two seconds; if it gives up, run it again.
  Decisions from before its start time are not in the journal.
- **`write`** copies new decisions to the store, in order, and moves the
  complete-to time, also when there was nothing new. A decision that this database
  answered before that time is in the store. An old time means that nobody writes.
  One database writes, and the store names it: a copy or a standby that became
  the primary is refused until `--take-over` says that it is the live one now.
  A restored database is refused too, but two restores of one backup can look
  the same: what surely stops them is `expect-restore`. `--keep-days` also
  removes older decisions from the store. **It must be longer than the age of the
  oldest backup you may still restore.** It removes nothing from a damaged store.
- **`expect-restore`** raises the generation in the store. From then on no
  database can start to write until its replay is complete. It needs no database.
  It can't stop a `write` that is already under way: first stop whatever runs
  `write`, and wait until the last run has ended.
- **`resume-original`** is for a cancelled restore with a newer confidential
  decision on the original writer. Follow the cancellation steps below.
  It publishes the current checkpoint and invalidates earlier approvals.
- **`replay`** applies every decision in the store that the database lacks, in
  one transaction. Without `--apply` it changes nothing and says what it would
  do: read that list first. With `--apply` it refuses a database that is already
  complete for the store's generation. That does not prove that `expect-restore`
  ran: a backup from before an earlier restore passes without it, and the old
  database could then go on writing. So run `expect-restore` for every restore.
  `replay` lists what it applied, which subscriptions the provider has not ended,
  what began after the backup, and what it can't apply yet, and ends with 0 only
  when nothing is left to apply. Until then, run it again as often as needed. If a
  run is cut off, run it once more: "This database is complete for generation N"
  then says that the cut-off run had saved everything. Run `replay` without
  `--apply` to read its list, and go on. Just before it commits, it looks at the
  store once more and refuses if that has changed. A decision that arrives later
  is not in its list, and the next `write` refuses.
  `--older-backup` allows closure and stop replay on a pre-start copy. That
  copy cannot prove the missing interval, complete or take over.

**Record every omission.** You may leave out a mistaken closure or gift stop.
For a legitimate stop with an unfinished checkout, first follow the steps
under “Can't be applied yet” below. Omit that stop only after confirming
the subscription has ended in Stripe and recording the evidence. Use the
same positions on each applicable dry run, including the separate review
copy, and on the matching application. Never omit a restricted decision.

If you restore because an organization was closed by mistake, the journal
holds that closing too, and `replay` would repeat it. Its list starts each
line with a position. Give the
wrong ones to both runs, for example `--leave-out 7,12`. The organization then
stays open, and it can be closed for good later. A backup that already holds the
decision is refused: take an earlier one. A decision once applied can't be taken
back, so if you see the mistake too late, restore the backup again. Write the
positions down with the restore: a later restore from a backup made before this
one needs them again.

`replay` closes the organization again even when its restored monthly gifts look
open: they were settled when it closed. The same holds for payments, refunds and
Stripe events that the backup shows as unfinished. The usual command would refuse
to close over them; `replay` does not. They stay on the list for the table in
step 4, like those of every other organization. To have them finished before the
organization closes, document the temporary deferral, give that position to
`--leave-out` on the review and application runs, bring its payments up to
date and close it with the usual command before reopening.

`replay` stops a gift through the donor's own stop, with the time of the first
one, and asks the provider again. If the subscription had already ended there,
the provider can refuse that request: it then shows among the staff's requests,
and the gift stays stopped. If the journal closes the organization too, the
request stays unsent, because no worker sends for a closed organization. Nothing
is missing then: an organization can close only after every subscription has ended
at the provider.

`replay` repeats identity decisions with the command that made them, as far as the
backup allows:

- **An erasure** runs again in the name of the administrator who ordered it. If that
  person can't erase people in the backup, it waits: an administrator who can erases
  the person with the usual command. An organization that was closed later stays open
  until then, because a closed one takes no erasure.
- **A closed or locked login** is refused by Core at once. The auth server has its own
  list of users, so the report names the login under **"Ended here, but the auth
  server still lets the login in"** until it is deleted there, or banned for a lock.
  While the workers are off, do that in the Auth dashboard of the new project, then
  run `replay --apply` again.
- **Ended access** that was granted again after the backup stays ended, because the
  journal holds no grants. An administrator grants it again. An organization can be
  left without an administrator: then an operator invites one. What the restored
  database grants after the replay is never ended again by the same decision.
- **A donor account that moved** waits for
  `scripts/db/move-donor-accounts.mjs`, because the journal holds no address. If the
  new login was closed, locked or lost its access after the move, `replay` ends the
  donor account at the old login instead. Don't move that one. That also holds when the
  new login is in the backup already, because the backup fell in the middle of the move
  or after an earlier move that was taken back.
  Only a closed login also stops the gifts of that account, old pledges included.
  If just its access ended or it was locked, the gifts go on, as they did before.
- **A closed login that a donor account had moved away from** waits until that
  account has moved again, because closing the login first would stop the gifts of an
  account that is still live. Move the account, then run `replay --apply` again. If
  the account had lost its access at the new login, grant it again at the old login
  first, move the account, and end or lock its access at the new login once more.
  A closing also waits for an account that had moved back.
- **Ended access of a login that a donor account must still leave or come back to**
  waits until that account has moved, because the move makes the access live again.
  Move the account, then run `replay --apply` again, and the access ends.

None of these can be left out.

- **"The provider has not ended the subscription"** names a gift whose payment
  account is disconnected in the backup, or whose request to the provider had
  failed when the backup was made. Look the subscription up in Stripe and end it
  there if it is still active, or the donor is charged again. `replay` names the
  gift until the request is sent again or Core knows that the subscription has
  ended. So if you lost the list, run `replay` without `--apply` once more.
- **"Can't be applied yet"** can include a restricted decision, which must
  follow the procedure below. For a gift with an unfinished checkout, send
  the events of that subscription again from Stripe, then run `replay --apply`
  again. As long as one gift waits, `write` is refused, and new decisions have no
  copy outside the database. So if a gift can't be brought up to date, end its
  subscription in Stripe by hand and give its position to `--leave-out`.
- **"Not in this backup"** names what began after it: a gift, an organization, a
  login, a person, a membership or an invitation. `replay` can't act on it and counts
  it as done. The subscription of such a gift can still be
  active in Stripe and charge the donor. Find it through
  `public.recurring_execution_legs` in the old project, or by its start date in
  Stripe, and end it there.

### A restricted decision must be settled before opening

This rehearsal covers new Support handovers only while every kind is on.
It does not cover earlier transfers, direct email intakes, files, disposal or
new claims to access. Do not put a name, address, message, case, conversation
key or the identity of a carer into a restore ticket or log. Keep the bucket,
the dump and the detailed comparison under separate, restricted custody.
The report gives a position for a restricted decision. Use that position only
in the confidential review. General operators get no case lookup.
These six steps assume an active journal. For a hosted project that has never
had one, follow the manual procedure in step 4 of “Restoring A Hosted Database”.
A missing or damaged journal is never a reason to switch to that procedure.

1. **Prepare a recoverable copy.** Isolate the source from application writes
   and drain in-flight transfers and mail before the final `write`. Collect
   any donor stops through cutover. Finish the write, take a confidential
   backup after it, and keep its time and the outside generation. A changed
   handover, case link, participant, receiver, emergency grant, review or
   reply can require another write and backup. Repeat both when someone
   appoints or removes a receiver, even if that person is inactive. Also
   repeat both if a login with access becomes linked to the worker on the
   case or that link ends.
   Keep backups through the retention window. A record past the head can
   mean an interrupted write. Finish on the original writer before raising
   the generation if possible.
2. **Keep every restored target isolated.** Deny all ordinary reads and writes,
   including search, exports, previews, caches, mail and jobs. Check that the
   old credentials cannot reach it. Run `expect-restore` for each attempt
   to put a candidate back in service.
   Match the intended database and bucket. Run `replay` first and read its
   report. A dry run rolls back. Applying can settle unrelated closures and
   donor stops while a restriction waits. Never use `--leave-out` for it.
   A closure must name the same organization in both fields. The script
   refuses a malformed record before applying anything. Preserve the
   suspect store and locate an intact copy. Never relabel a record.
3. **Reconcile privately.** If a public copy survives, the private original
   or withdrawn mail is missing, a provider message ID differs from the
   sealed original, access differs or coverage is uncertain,
   keep the target offline. Discard that isolated attempt and use a verified
   later backup. Even if the old writer is lost, a backup holding the last
   matching checkpoint can pass. The journal cannot reconstruct a body or
   grant. Do not create another case, delete records, repeat a transfer as
   another person, change a marker by hand or treat an empty inbox as proof.
4. **Confirm authority separately.** The authorized custodians must account
   for every change through cutover, including before start and after the
   complete-to time. Check access terminations, worker links, current
   participants, emergency access and its reviews, recipients, replies,
   file custody and later withdrawals against independent evidence.
   A matching checkpoint proves the state at the cut only. Without a
   trustworthy interval or matching copy, stay offline.
5. **Keep readers off the candidate.** Opening the first page can mark a
   reply read and invalidate the comparison. For authorized content checks,
   restore a separate isolated copy of the same backup, even if the old
   writer is gone. Use the same generation and intact journal. Require a
   successful dry `replay` on the review copy before reading. Include the
   same documented omissions for closures and stops. Never run
   `expect-restore`, `resume-original`, `replay --apply` or `write` for that
   copy. Only a currently authorized person using the normal human route
   may inspect the thread. Confirm ordinary staff cannot find, count or export it
   and only the neutral notice remains at the old address. Preserve the
   private access log under restricted custody and retire the review copy
   without carrying any changes back. If someone opened the candidate,
   keep it offline and start again from the untouched backup with a fresh
   generation. Never reset an unread flag or remove an opening log.
6. **Verify the same target again.** Require successful `replay --apply` for
   the expected generation, a clean dry run and `write --take-over` before
   opening. Resolve the other rows of step 4 too. Keep isolation until then.
   Any change invalidates review. Re-establish the cut and check again.
   The script serializes journal commands on one database. It cannot stop
   a second database or a reader with working credentials.

The private source map gives a conversation a fresh random key, even when
another conversation had the same Support address. Only the original handover
can move that key to the intake. The writer keeps its comparison of sealed
messages and access inside Postgres. Only a random checkpoint goes in the
head. The comparison includes expired decisions retained locally. Preserve
all four private journal tables. A bucket or backup that lacks a kind, or the digest
in its head, lacks coverage.
Use fresh disposable fixtures for this version. The guarded rollback applies
only before activation. After activation preserve evidence and repair forward.

**To rehearse a replay,** use a copy of the bucket and a restored copy of the
database that you throw away afterwards. `replay --apply` asks the provider to
end subscriptions as soon as workers run on that database, so none may.
`expect-restore` on the live store stops the live database from writing.

**If the restore is cancelled**, stop all writers and isolate every candidate.
Confirm independently that the original database is intact, has never been
restored in place and is still the only source of live decisions. Two restores
can share an identity. Have the custodians reconcile any changes since the
last write, including access removals. If any of this is uncertain, keep
everything offline and follow the confidential review above.

The store may have accepted a new checkpoint even if the writer could not
read it back. The database keeps both the previous proof and the pending
one until it confirms which checkpoint is in the store. Never replace the
head or edit the proofs by hand.

1. On the original, run `replay`. Confirm there is nothing to apply or
   omit. Run `replay --apply`. If it completes, run `write`. A login that
   was closed or locked just before can still be owed to the auth server:
   delete or ban it there first.
2. If only a restricted decision remains unsettled because the original
   has newer activity, run `resume-original` on that database. It checks
   the previous cut, the retained decisions and current containment.
   After an interrupted write, every uploaded record must still match,
   including records beyond the last checkpoint. The original can finish
   numbering and uploading the remaining decisions. It advances the
   generation again so a previously cleared copy cannot take over. It
   never restores former access. If it refuses, stay offline.
3. The command runs `write` before reporting success. If interrupted, keep
   every copy offline. Check the generation and run a dry `replay` on the
   original. If the original has already resumed, finish with `write`.
   Otherwise repeat the cancellation checks from step 1. Stop if the
   evidence disagrees. Never use `--take-over` to force a resumption.
4. Confirm a clean dry `replay`, take a new restricted backup and retire the
   candidates before restarting the original. Never run `resume-original`
   on a restored or review copy.

### When it refuses

| Message                                                        | What to do                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Another database writes to this store                          | Find out which of the two is the live one before you run anything else. If it is this one, complete its replay and run `write --take-over`. If not, leave it alone                                                                                                                                                  |
| This database has not applied generation N                     | Run `replay`, then `replay --apply`. For a cancelled restore, follow the original-writer checks above before resuming.                                                                                                                                                                                              |
| The store holds decisions that this database lacks             | If this database was restored, `expect-restore` was forgotten, or the old database wrote once more after it: stop that one, run `expect-restore`, then `replay` and `replay --apply`. If it was not, another database wrote to this store: go on as in the next row                                                 |
| The store holds another record at position N                   | Two databases wrote to this store. Stop the one that is not live. On the live one run `expect-restore`, `replay`, `replay --apply` and `write --take-over`. It repeats the other one's decisions and adds its own after them, so read the list of `replay` and leave out what was never meant for the live database |
| The journal is off in this database                            | For `replay`: a backup from before the journal needs `--older-backup`. Any other database is the wrong one                                                                                                                                                                                                          |
| relation "private.outside_journal_records" does not exist      | The backup is older than the journal's migration. Apply the missing migrations first, then run `replay --older-backup`                                                                                                                                                                                              |
| This database is complete for generation N                     | This database has answered for this restore already, also if the last run was cut off after it had saved: read its list with `replay` without `--apply`, and go on. After a new restore, run `expect-restore` first                                                                                                 |
| canceling statement due to lock timeout                        | Somebody else holds a row or a table that the run needs. Nothing was changed. Run it again                                                                                                                                                                                                                          |
| The store changed during this run                              | For `write`: run it again. For `replay`: another database still writes. Stop it, then run `replay` again                                                                                                                                                                                                            |
| The store holds no `records/...`                               | A decision was lost. Keep the target offline and find a complete copy                                                                                                                                                                                                                                               |
| A decision in the store is not the one that was written        | A record or the head was changed. Keep the target offline, preserve this store and find an intact copy. On the live database `write` without `--keep-days` still takes new decisions                                                                                                                                |
| This store ends at position N, but it held position M          | The store is an old copy, and decisions are missing from it. Keep the target offline and find the current store                                                                                                                                                                                                     |
| The decisions up to position N are not the ones of the receipt | The wrong store, or a store that was written over. Keep the target offline                                                                                                                                                                                                                                          |
| The receipt for position N is older than the store reaches     | Use the newest receipt                                                                                                                                                                                                                                                                                              |
| The store listing disagrees with the records read              | Keep the target offline. Stop the old writer and check for a missing record, even after the last checkpoint. Find a complete copy before replay or takeover.                                                                                                                                                        |
| This database belongs to another journal                       | If the journal was started over after this backup, see below. If not, it is the wrong store or the wrong database                                                                                                                                                                                                   |
| This database already answers for a later generation           | An old copy of the store, or the wrong one                                                                                                                                                                                                                                                                          |
| This backup is older than the journal reaches                  | Decisions expired that the backup lacks. Use the table in step 4                                                                                                                                                                                                                                                    |

**A gap between journals cannot be certified.** Keep the old database and
store intact. A restart into a fresh bucket does not repair a lost position
or prove a missing interval. Use the restricted procedure above.

## Restoring A Hosted Database

This is the procedure for a real loss. **It has not been rehearsed on a hosted
project.** The hosted rehearsal of
[plan section 8.5](../audits/core-crm-cms-database-target-architecture.md#85-backup-and-restore)
(WP10, #2683) needs point-in-time recovery, a disposable project and a second
store for files, which cost money. Decisions D-15
(O-7), D-37 and D-44 in the
[implementation record](../audits/core-crm-cms-database-implementation-record.md)
hold it back until the owner approves the cost. The containers above prove none
of the steps below. **The order of the steps is untested too**: nobody has tried
on a hosted project how the old one behaves once its keys are gone, or what a
paused Vercel project does with previews that already exist.

Restore into a **new project**, and keep the old one readable. A restore in
place overwrites the only record of what happened after the restore point. Ask
the owner before starting: a new project has a monthly cost.

### 1. Stop everything that writes or sends

Do this before the restore, in this order, and undo it only in step 6. A restored
database holds work that was already done after the restore point. A job that
runs on it can charge, refund or send a second time.

1. **Background jobs.** Pause every Inngest function of the admin app, and choose
   **Cancel immediately** each time. The list is `functions` in
   `packages/api/src/workflows/serve.ts`. With the other choice, Inngest's
   default, a held run goes on with its next step after you resume, using
   results from before the restore. Record the time and the runs it cancels.
   Inngest finishes the step a run is in, so wait until none is running. Events
   that arrive during the pause are kept and skipped.
2. **Applications.** Pause the three Vercel projects.
3. **The old database.** Cut the applications off from it, so that no build can
   write there again. Pausing alone does not do that: every existing deployment
   keeps the address and keys it was built with. That includes
   `core-development` and the previews, which use the same project as
   Production until WP11 ([environments](./environments.md)).
   - First make one secret API key that no application holds. Steps 3 and 4
     still read rows and copy files from the old project.
   - Then deactivate the legacy `anon` and `service_role` keys, and delete every
     publishable and secret key the applications hold. A deleted key does not
     come back.
   - Give `cms_runtime`, and any other database login an application uses, a new
     password that no application holds, and end its open sessions.
   - Check it: a request with each old key and a login with the old
     `cms_runtime` password must be refused. Do not go on until they are.

Until step 6, only one admin app points at the new project: one that nobody else
can reach, for the commands of step 4. No worker does.

### 2. Restore

**First read what will act on its own.** `pg_cron`, `pg_net` and `wrappers` start
in the copy as soon as the restore ends, and Supabase offers no way to hold them
back. Core's migrations install none of the three, but the old project may have
them. Read this there:

```sql
SELECT extname FROM pg_extension
WHERE extname IN ('pg_cron', 'pg_net', 'wrappers');

SELECT t.tgrelid::regclass, t.tgname
FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
WHERE NOT t.tgisinternal
  AND (p.pronamespace::regnamespace::text = 'supabase_functions'
    OR p.prosrc ~ '\mnet\.http_');

SELECT srvname FROM pg_foreign_server;
```

If `pg_cron` is listed, read `cron.job` too. Removing one of them now does not
remove it from an earlier restore point. So if one acts outside the database,
first make its target refuse the calls, or have the owner accept that it will
run.

A logical restore with the Supabase CLI lets you take them out first. It is no
substitute for a restore point: it copies the database as it is now, with the
damage, and it does not carry the encryption root key.

**If an outside journal runs,** stop its schedule on the old project and wait until
no `write` is under way. Run `write` there once more, if that project can still be
read, and then `expect-restore`
([The outside journal](#the-outside-journal)). Write down the complete-to time
that `expect-restore` prints: after the new project has taken over, the store
shows a later one.

**Then restore.** In the old project's dashboard, open Database, Backups,
**Restore to a new project**, and choose the latest point before the damage.
Write down that exact time as the restore point. Do not delete the old project:
its backups go with it. Supabase does not let a project made this way be the
source of another copy.

### 3. Make the new project quiet and complete

- **Extensions that act on their own.** Run the queries of step 2 on the new
  project. If one of the three is there, it may already have run: read
  `cron.job_run_details`, and `net._http_response`, which keeps answers for six
  hours. Unschedule each job in `cron.job`, and disable `pg_net` and `wrappers`,
  before you do anything else here.

- **Mail.** The custom SMTP sender is an Auth setting, so the copy has none.
  Leave it unset until step 6.
- **Settings that are not copied:** Auth settings and API keys, Realtime
  settings, Edge Functions, and Storage buckets with their objects. Set Auth and
  the buckets again from source.
- **Stored files.** A restore brings back the rows about files and not the
  files. No hosted second copy runs yet, so copy them from the old project. If
  the old project is lost, they are lost. Once one runs, load them from it with
  `restore` after the buckets are set again
  ([The second copy of stored files](#the-second-copy-of-stored-files)). The
  script must first be allowed to reach a hosted address.
- **Passwords.** Daily backups do not keep the passwords of custom roles. Point
  the release environment at the new project
  ([Secrets and variables](./release-job.md#secrets-and-variables)), then
  dispatch `set-cms-role-passwords`, which covers `cms_owner` and `cms_runtime`
  ([The CMS role passwords](./release-job.md#the-cms-role-passwords)). Run it
  after a point-in-time restore too: it leaves a password that works alone. The
  rehearsal's list of custom roles shows whether a later migration added
  another.

### 4. Carry over what must not come undone

A restore gives back access, permission and work that somebody had already
ended. Compare the old project with the new one from the restore point on, and
apply each later decision to the new project with the command staff or operators
use for it, not by writing rows. At least:

| Later decision                                     | Where to look in the old project                                                                                    | What a journal would leave to do by hand                       |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Support handovers to Member Care                   | Authorized custodians compare the intact source, private history and subsequent access decisions as described below | The whole confidential review                                  |
| Organizations suspended or closed                  | `public.tenants`                                                                                                    | Suspensions                                                    |
| People erased                                      | `private.person_erasures`, `private.erased_parties`                                                                 | Erasures that `replay` names as waiting                        |
| Logins closed or locked                            | `public.profiles`, `private.account_closures`, `private.login_locks`                                                | The auth server's own deletion or ban                          |
| Donor accounts moved to another login              | `private.donor_logins`                                                                                              | Each move, with the operator's script                          |
| People whose access ended, and revoked invitations | `authz.memberships`, `authz.platform_operators`, `public.membership_invitations`                                    | Roles narrowed in another table, and operators' support access |
| Monthly gifts stopped                              | `public.recurring_groups`                                                                                           | Gifts that staff or the provider ended, and old pledges        |
| Unsubscribes, bounces and complaints               | `public.email_suppressions`                                                                                         | All                                                            |
| Pages and stories withdrawn, people made private   | `public.site_release_heads`, `public.parties`                                                                       | All, except what an erasure withdraws                          |
| Files purged                                       | `public.media_storage_generations`                                                                                  | All                                                            |
| Payments, refunds and mail already sent            | `public.recurring_provider_ops`, `public.workflow_dispatch_requests`, and the event lists in Stripe and in Resend   | All                                                            |

Accepted contracts set this order: later restrictions first, then readers and
jobs
([ADR-0038](../adr/0038-purpose-owned-records-schedules-and-verified-disposal.md),
`openspec/contracts/document-production.md`,
`openspec/contracts/missionary-workspace-depth.md` REQ28-Q22,
`openspec/contracts/governed-sms.md`,
`openspec/contracts/enterprise-identity.md`).

**No hosted journal runs yet.** Perform the table checks by hand. Keep the
confidential review and isolation rules above. Without a journal there is
no generation, checkpoint, replay or writer to take over.

1. Instead of a writer cut, preserve the isolated original, the backup time
   and independent transfer, access and delivery history through cutover.
   Authorized custodians must account for every transfer and later change.
2. Before reading on a separate review copy, compare that copy and the
   untouched candidate with those records under restricted custody.
   Verify the original sealed messages, withdrawals, neutral Support notice,
   recipients, current authority and access removals. Include changes from
   before the backup. Keep ordinary readers and jobs off both copies. Use
   the normal human route only on the review copy. Preserve its restricted
   access log and retire that copy. Do not copy its activity back.
3. Before opening, repeat the comparison on the untouched candidate and
   record the custodians’ confirmation without confidential details. If
   coverage or current access cannot be proved, keep the whole target offline.

If a hosted [outside journal](#the-outside-journal) is approved later,
also follow the full journal procedure, including the dry review, application
and takeover. Use the same omission rules for mistaken decisions and a
verified subscription end after an unfinished checkout. Never leave out a
handover. Reconcile the interval from just before the recorded complete-to
time through cutover.

If the old project cannot be read, only the outside records are left: Stripe,
Resend, and the logs of Vercel and Inngest. Treat every item in the table that
they cannot settle as unknown. Keep its organization, page or sender closed
until somebody responsible has decided.

#### Private check-ins (AL-2141)

Keep the copy isolated from applications, direct RPC callers and
[`check-in-cleanup`](release-job.md#when-check-in-cleanup-is-inconclusive-al-2141).
Cancel and drain old runs. Check that both reader and job connections fail.
Removing the period still permits retained reads, clears and exact retries.
Organization recovery excludes drafts and receipts. The outside journal cannot
tell whether anyone cleared a draft.

1. Have the source and access owners identify the intact original and the last
   committed change after all writers stopped. Keep it fenced through cutover.
   A checkpoint must cover that point, including later clears and deletions,
   both sets of operation IDs, original deadlines, logins, assignments and
   organization status. A matching pair of old copies proves no such coverage.
2. If the whole final source is sound, discard the stale candidate and restore
   a fresh consistent snapshot from that source. End restored sessions. Compare
   the complete protected state against the still-fenced original. Never merge
   old rows, replay a save to recreate text or restart a deadline. Have the
   second reviewer in step 5 confirm coverage and equality before step 6.
   Record only the cutover point, result and reason. Never inspect or log
   writing, writer identities, receipts or comparison values.
3. **Hold on any gap.** If the original is damaged, missing or still changing,
   the comparison fails or any interval is unaccounted for, give the source
   and access owners the missing interval or failed check. Keep the affected
   reads, commands and job offline until they can prove the complete state.
   If those paths cannot be isolated separately, do not switch to this copy.

The [offline rehearsal](../../tests/unit/acceptance/issue-2141/check-in-restore.realstack.acceptance.test.ts)
uses synthetic records only. On an isolated, migrated and seeded disposable
PostgreSQL 17 server, use a host with `psql` and Docker with host networking.
The test runs `pg_dump` and `pg_restore` in the
[pinned PostgreSQL 17.11 image](../../scripts/api-contract/stack.mjs).
Make sure Docker has the image locally, then set
`TENANT_GUARD_IT_ADMIN_DATABASE_URL` to its loopback URL, close other sessions
and run `bunx vitest run --maxWorkers=1 --no-file-parallelism tests/unit/acceptance/issue-2141/check-in-restore.realstack.acceptance.test.ts`.
It holds new connections with `ALLOW_CONNECTIONS false` and uses the remaining
owner session on each database for the [read-only check](../../scripts/sql/check-in-restore.sql).
Only one matching digest per side passes. No result or an error keeps the copy
closed. This proves neither hosted isolation nor recovery from a lost original.

### 5. Check before opening

- Require confirmation from authorized custodians that no transferred
  conversation is exposed and current access has been verified. Keep the
  entire target offline while that is unknown. If a journal runs, require
  completion and `write --take-over` as described above before any reader
  or job connects. Invalidate stale caches before reconnecting.

- Fetch the bytes of every media row and every receipt row, an issued receipt and
  a public image among them, as
  [plan section 8.5](../audits/core-crm-cms-database-target-architecture.md#85-backup-and-restore)
  requires. The files were copied by hand, so a part can be missing. Do not open
  while one is. With a second copy, `check` shows that its manifest covers every
  row, and `restore` without `--apply` then reads each of those files in the new
  Storage. It names a file that differs, but only counts the missing ones, and
  missing files alone do not make it fail. This step passes only when it ends
  without a failure **and** says both `Would restore: 0` and
  `Would repair the metadata of: 0`. `restore --apply` puts files and metadata
  back and names every file it could not. Both commands print the manifest they
  used: it must be the same one, and no copy may run in between. Without a second copy,
  Core has no tool for this check.
- **Keep restored agents from working.** A backup can bring back a program
  that someone disconnected or an agent they stopped. Keep
  `AGENT_CONNECTIONS_ENABLED=false` on the isolated admin app and on every
  deployment in step 6. The switch leaves earlier grants in the database.
  Record the result for each organization after step 4.
  - **Active.** In the isolated app, have an administrator with
    `people.manage_members` open **Administration → Agents**. Go directly to
    `/settings/agents` if the entry is hidden. If any agent is working, choose
    **Stop all agents** and confirm. This runs `stop_all_agents` for that
    organization alone and permanently ends its agents, their connections and
    unused approval codes. Reload and record **No agent works now** or
    **No agents yet**. Either message on the first read also passes. A failed
    read or missing permission leaves this check open.
  - **Closed.** Verify and record the closure. Leave the organization closed.
  - **Suspended.** Keep the suspension in place. Administrators cannot list or
    stop agents while it holds. Record the outstanding stop with the suspension.
    If the organization is later approved to return, first keep access isolated
    and connections disabled. Once active, complete the administrator check
    above before anyone else can use it.

  Repeat these checks after every restore. Enabling connections again requires
  a separate decision. New access requires new agents and fresh consent.

- End every session, so a session that was revoked after the restore point does
  not come back.
- Have a second person read the list from step 4 and confirm each line.

### 6. Open

1. Give the three Vercel projects the new project's settings
   ([environments](./environments.md)) for Production, for `core-development`
   and for Preview.
2. Unpause the three projects. A paused project accepts no new deployment, so
   there is no way around this. It brings back the **previous** production build,
   which still holds the old project's address, and it stays until the new build
   is promoted. The cut-off in step 1 is what keeps it from writing there.
   Visitors see errors until then.
3. Dispatch `release` with `apps: all` at once. The job runs the catalog gates,
   the schema fingerprint and the migration heads on the new project, and then
   builds and promotes one app at a time ([release job](./release-job.md)).
4. If a gate fails, or a promotion stops part way, pause the three projects
   again before you look for the cause. Do not put an app back on its earlier
   deployment: that one holds the old address.
5. When all three are live, compare the event lists in Stripe and Resend with the
   new database once more, for what arrived while the previous build answered.
6. Deploy `core-development` again. Delete the previews made before the restore,
   and make new ones where they are needed.
7. Set the Auth SMTP sender.
8. Resume the Inngest functions one at a time, with those that move money and
   send mail last. Before each, read the work it would pick up. Treat the runs
   cancelled in step 1 like the skipped events: replay one only if its work did
   not happen.
9. Keep the old project, readable and without writers, until the owner says it
   can go.

Official references:

- [Restore to a new project](https://supabase.com/docs/guides/platform/clone-project)
- [Database backups](https://supabase.com/docs/guides/platform/backups)
- [Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys)
- [Pausing a Vercel project](https://vercel.com/docs/projects/managing-projects#pausing-a-project)
- [Pausing Inngest functions](https://www.inngest.com/docs/guides/pause-functions)

## Bringing Back One Organization's Updates

When one organization has lost ministry updates and the rest of the database is
fine, do not restore the database. That would take every other organization back to
the restore point too. Put the lost updates back into the live database instead. The
others are not touched, nobody has to stop working, and a donor can stop a monthly
gift at any moment.

**It reaches databases on this machine only**, like the other recovery tools. It may
reach a hosted one when the owner has approved the hosted rehearsal of #2683. The
intent and the further steps are in the change
[recover-one-organization](../../openspec/changes/recover-one-organization/proposal.md).

1. **Restore a backup from before the loss** into a database that nothing uses. It
   holds every organization's records, so guard it like the live one. First read
   [what will act on its own](#2-restore) in a restored copy.
2. **Compare.** This changes nothing. Keep the plan outside the repository:

   ```bash
   COPY_URL=postgresql://postgres:postgres@127.0.0.1:55432/postgres \
   LIVE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \
     node scripts/ops/organization-recovery.mts compare \
     --organization <organization id> --plan ~/recovery-plan.json \
     --copy-url-env COPY_URL --live-url-env LIVE_URL
   ```

   It prints for each table how many records are missing, changed or new, and writes
   the missing updates to the plan: title, date, and when each was deleted and by which
   login, if the audit log says so. It skips both private check-ins and their
   operation IDs. Only the writer can read a check-in.

3. **Let the organization choose.** Missionaries delete updates on purpose. Take
   those out of `updates` in the plan. Every update that stays in the plan comes
   back.
4. **Put back.** Run `put-back` with the same `--plan` and both `-url-env` options.
   It says what it would do. Run it again with `--apply`. Each update goes back whole
   or not at all. A second run finds the updates there and leaves them, so run it again
   if it broke off.
5. **Tell the staff.** Approved updates wait for their review again. Until then nobody
   else sees them. They and their comments come back as they were at the backup, so a
   later correction is lost. Approving an update shows its comments too, so staff read
   both first.
6. **Delete the copy and the plan.** A title can name a protected worker.

What does not come back:

- **Records that changed.** They are counted and stay as they are. Staff correct them
  by hand.
- **Other kinds of records**, also when they are missing. `put-back` knows only
  ministry updates with their comments, likes, prayers and fires. If the update itself
  still exists, a comment that is missing on it stays away too.
- Comments that staff deleted, and comments and reactions of a person whose login is
  gone, with the replies to them. The command says how many.
- Picture files. A database holds only their names.
  [The rehearsal below](#rehearsing-the-recovery-of-one-organizations-files) shows
  whether the second copy has them.

The website's pages (`cms`) and tables without an organization's id are not compared.

| Message                                                  | What to do                                                                    |
| -------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `Not put back: 1`, then the update and a reason          | The others are back. Remove the reason and run it again, or leave that update |
| `Its author isn't known, so staff could not approve it.` | It would stay hidden for good. Have somebody write it again                   |
| `The organization is closed, and it stays closed.`       | Nothing. A closed organization is not repaired                                |
| `The database login can't read every record.`            | Use a login that row security does not limit, such as `postgres`              |
| `… exists already.`                                      | Name another file for the plan, so that nobody's choices are overwritten      |

### Rehearsing the recovery of one organization's files

A restored database proves nothing about files. `verify-files` takes the database
copy and the [second copy of stored files](#the-second-copy-of-stored-files), and
reads every file that one organization's records need:

- **Media** (`cms-media`): each image and each of its smaller sizes.
- **Receipts** (`gift-files`): each finished receipt file.
- **Private files** (`private-files`) and **images in email** (`email-assets`).

Each file must be in the newest manifest and in the second store, with the size and
SHA-256 digest that the database records. No row holds the digest of an email image,
so the manifest's counts for those. A file's custom metadata must be the same in the
manifest and the database copy.

It changes nothing and has no `--apply`. It refuses a database, a store or a proxy on
another machine. `--confirm-offline-copy` is your word that the database is a restored
copy that nothing uses. The command can't tell that for itself: a tunnel to the live
database also has an address on this machine. Nothing schedules it.

1. Run `stored-files:copy copy --apply`, or use the newest copy. Choose a backup **no
   later than** the manifest's time.
2. Restore the backup into a database that nothing uses.
3. Run the command for each organization you rehearse:

   ```bash
   COPY_URL=postgresql://postgres:postgres@127.0.0.1:55432/postgres \
   FILES_KEY_ID=<key id> FILES_KEY=<key> \
     node scripts/ops/organization-recovery.mts verify-files \
     --organization <organization id> --copy-url-env COPY_URL \
     --files-endpoint http://127.0.0.1:54321/storage/v1/s3 --files-region local \
     --files-key-id-env FILES_KEY_ID --files-key-env FILES_KEY \
     --files-bucket second-copy --confirm-offline-copy
   ```

It passes only when it says `Failures: 0` and ends with status 0. Record the counts,
such as `Receipts (gift-files): 12 of 12 verified`. `0 of 0` also passes, so compare
the counts with what the organization should have. A receipt that Core had not
finished has no file, and is counted on a line of its own.

Each failure names the bucket, the file and one reason. A key that Core made from IDs
and digests is shown. Any other key can hold a name that a person chose, or belong to
another organization, so the report shows the start of the key's own SHA-256 digest
instead. To find that file, compare it with
`left(encode(sha256(convert_to(name, 'UTF8')), 'hex'), 16)` over `storage.objects`, or
over the keys in `public.media_assets`. The files of other organizations are not read
and not named.

| Reason                                     | What it means                                                                                                                               |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `missing`                                  | The manifest lists the file and the second store lacks it. The next `copy --apply` brings it back from the primary                          |
| `unreadable`                               | The second store records the file and can't give its bytes                                                                                  |
| `another size`                             | The file was cut off or replaced. The next `copy --apply` reads it again from the primary                                                   |
| `other bytes`                              | The size is right and the digest is not. `copy` trusts the size, so remove that object from the second store first, then run `copy --apply` |
| `other custom metadata`                    | The manifest and the database copy differ. A receipt without its `receiptProjection` is withheld from the donor                             |
| `not in the manifest`                      | The backup is later than the manifest, or the copy never had the file                                                                       |
| `the manifest disagrees with the database` | The two record another size or digest for the file                                                                                          |
| `two rows disagree about it`               | Two records give one file another size or digest                                                                                            |
| `outside the organization`                 | A record names a file of another organization, or the manifest gives this file to another one. The file is not read                         |

A missing or damaged manifest, and an organization the copy doesn't know, stop the
command before it reads a file.

This proves the second copy on this machine. It is not the hosted rehearsal of #2683,
and it does not put a file back: `stored-files:copy restore` does that, for all
organizations at once.

## Deployment Cost And Reliability Control

Vercel affected-project deployments are the first monorepo spend-control gate
for the three Core app projects. Verify the live project setting with:

```bash
bun run verify:vercel-affected-projects
```

Use the full build-control verifier when changing Vercel build controls:

```bash
bun run verify:vercel-build-controls
```

The app-level `vercel.json` files still own the ignored-build command for each
Vercel project as the source-controlled fallback:

- `apps/admin/vercel.json`: `node ../../scripts/vercel/should-ignore-build.mjs admin`
- `apps/donor/vercel.json`: `node ../../scripts/vercel/should-ignore-build.mjs donor`
- `apps/missionary/vercel.json`: `node ../../scripts/vercel/should-ignore-build.mjs missionary`

The affected-project gate should skip unchanged projects before they occupy a
Vercel build slot. The helper skips docs, tests, phase evidence, OpenSpec-only
text, and other non-runtime changes while failing closed for unknown apps,
missing diffs, empty diffs, or Git errors. Shared runtime inputs still build all
affected apps.

The same `vercel.json` files also pin Vercel builds to root Turbo scripts:

- `apps/admin/vercel.json`: `cd ../.. && bunx bun@1.5.0 run build:admin`
- `apps/donor/vercel.json`: `cd ../.. && bunx bun@1.5.0 run build:donor`
- `apps/missionary/vercel.json`: `cd ../.. && bunx bun@1.5.0 run build:missionary`

Those commands keep each project app-scoped while letting Turbo reuse the
monorepo task graph and Vercel Remote Cache.

The app-level branch gate allows only `production` and `develop` Git deployments,
explicitly disables the absent legacy `main` name, and closes all other branches with
`"*": false`. Vercel project settings should also keep Preview Deployments
disabled and set build queue behavior to `WAIT_FOR_NAMESPACE_QUEUE`.

## Checklist

- [ ] Environment names were inventoried without printing values.
- [ ] Sentry release/source map behavior was proven with and without
      `SENTRY_AUTH_TOKEN`.
- [ ] `/api/health` returned release metadata for all three apps or the
      production readiness report documented legacy `unknown` releases.
- [ ] Backup/restore proof ran against isolated disposable targets only, and is
      not reported as the hosted rehearsal.
- [ ] Vercel affected-project status, Remote Cache status, root Turbo build
      commands, build queue behavior, branch gates, and ignored-build behavior
      were tested if deployment controls changed.
- [ ] `docs/ci.md`, `docs/ops/deploy-checklist.md`,
      `docs/ops/environments.md`, and `docs/env-var-audit.md` match the
      implemented gate.
- [ ] Phase evidence records command results, target commit, provider status,
      and any explicit stop conditions.
