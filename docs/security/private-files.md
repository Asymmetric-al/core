# Private files

The private file store keeps files that only some staff of one organization may
read, such as a bank statement. It has a database half, migration
`supabase/migrations/20270357354000_al2437_private_file_store.sql`, and a server
half, `packages/api/src/files/` and
`packages/api/src/storage/private-file-store.ts` (AL-2437, reworked from
AL-3564). It has no page of its own. Its first kind is `bank_statement`, the file
a person imports into Accounting (`20270357355000_al1086_bank_evidence.sql`,
AL-1086). No browser role can reach the bucket `private-files`.

## What happens to a file

| Step  | What Core does                                                                                                                     | Status afterwards |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| Start | Checks the right to add, the declared type, size and name, and answers an upload link for one new address                          | `uploading`       |
| Check | The server reads the bytes back and records their size, digest and the generation of the stored object                             | `checked`         |
| Keep  | The feature keeps the file in the transaction that writes its own row. A file whose object was replaced since the check is refused | `ready`           |
| Open  | Checks the right to read, records the opening, and the server sends the bytes                                                      | `ready`           |

**A checked file is type checked, not scanned.** Core compares the first and last
bytes of a file, and for a CSV all of them, with the type it was declared as. It
does not look for harmful content. Until the scanner of task 2.3 in
`openspec/changes/add-files-documents` exists, no page, status or document may
call such a file scanned, safe or clean. Files are always sent as a download,
never shown inside a page of Core.

Between Check and Keep, `readUploadedPrivateFile` gives a feature's server code
the bytes of a checked file and their recorded digest, for example to read the
lines of a statement before it is saved. It asks the feature's `pending` command
first, so only the person who started the upload and still holds the right to add
gets them, and it refuses bytes whose digest is not the recorded one. It never
reads a kept file: `pending` answers only the status of such a file, without its
address, digest or generation. A kept file is read by opening it, which leaves a
record.

## Links

There is no download link, so there is no time during which one works. Core asks
the database again on every request and sends the bytes itself, uncached.
REQ29-D08 decides this: "Strict private purposes use current
requester-authorized, non-public/non-cacheable application retrieval and forbid
reusable provider bearer URLs". A download that differs from the recorded size
or digest breaks off before its last bytes.

The upload link is Storage's own. It works for two hours, which Storage fixes,
adds one object at one new address, and can neither read nor replace one. The
record waits three hours before it treats an upload as abandoned.

## The record of openings

Every opening that `tenant_guard.open_file` allows or refuses writes one row in
`public.audit_logs`, in the transaction that answers: who, under which
membership, when, which file, its kind, the purpose, and the refusal if there
was one. The row holds no file name, no address and no link. The roles that
requests and jobs use cannot change or delete it.

- A refusal is an answer, `{"opened": false, "refusal": "…"}`, and not an error,
  because an error would undo the record. A command must return that answer
  unchanged.
- **A caller without a live membership leaves no record.** The guard refuses that
  caller in `begin_human_command`, before `open_file` runs and before an
  organization is known to record it in.
- The record proves that Core allowed the opening. It does not prove that the
  bytes arrived or that a person read them.

## Keeping, holds and removal

A kept file cannot be deleted, by anybody, the owner of the database included:
the database answers `no_disposal_rule`. The accepted texts name no period and no
actor. REQ29-D12 forbids inventing one: "No universal number of years, read-reset
clock, global hold boolean or unconditional retain-forever fallback is
introduced". A disposal rule needs its own decision and its own migration. Until
then a file carries the name of its retention class, without a period.

A hold is a row of its own in `private.file_holds`: who placed it, when and why,
and who ended it, when and why. A hold cannot end without a reason. Several holds on one file stand apart. Both
reasons are free text, so they do not belong in a log.

The job `file-cleanup` runs every half hour. It gives up uploads that were
refused or never kept, and deletes their bytes at once and again after the upload
link has ended, because the link can put bytes back. It asks the database before
each deletion, and the database never gives it a file that still has a row, also
when the job's own list is old.

## Second copy

`private-files` is on the list of buckets that the second copy covers
([The second copy of stored files](../ops/scale-observability-reliability.md#the-second-copy-of-stored-files)),
for kept files only. That copy is not switched on. A restore through Storage
gives an object a new generation. Opening therefore compares the digest and not
the generation.

## Adding a kind

1. In the feature's migration, insert the row in `private.file_kinds`: the
   capabilities that may add, read and hold, the size limit, the types and the
   name of the retention class. An empty list lets nobody in.
2. Add the same rule to `FILE_KINDS` in `packages/api/src/files/kinds.ts`. A test
   compares both, in both directions.
3. Write the feature's own commands. Each starts with
   `tenant_guard.begin_human_command`, names its kind itself and never takes the
   kind from the caller. `start`, `pending` and `open` take `p_file_name`,
   `p_content_type` and `p_byte_size`, or `p_file_id`.
4. Refer to the file with a foreign key on `(tenant_id, kind, file_id)`, and call
   `tenant_guard.keep_file` in the transaction that writes that row. It answers
   the recorded `content_type`, `byte_size` and `sha256`. Use those for the
   feature's own row, not what the caller sent.
5. When the feature refuses an opening for a reason of its own, call
   `tenant_guard.record_file_opening` with a refusal code and return the same
   shape as `open_file`.
6. In a route, use `startPrivateFile`, `checkPrivateFile`,
   `readUploadedPrivateFile` and `openPrivateFile` from `packages/api/src/storage/media-store.ts` with the request's own session
   client, and `fileDownloadResponse` for the answer.

`tests/unit/acceptance/issue-2437/private-file-store-harness.ts` plants a kind
with all of these commands.
