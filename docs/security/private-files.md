# Private files

The private file store keeps files that only some staff of one organization may
read, such as a bank statement. It has a database half, migration
`supabase/migrations/20270357354000_al2437_private_file_store.sql`, and a server
half, `packages/api/src/files/` and
`packages/api/src/storage/private-file-store.ts` (AL-2437, reworked from
AL-3564). It has no page of its own. Its first kind is `bank_statement`, the file
a person imports into Accounting (`20270357357500_al1086_bank_evidence.sql`,
AL-1086). Its second is `opening_evidence`, a file that shows a balance with which
books in Asym open (`20270357366130_al3702_openings.sql`, AL-3702). Its third is
`sealed_care_file`, a file of a sealed Member Care case
(`20270357366632_al2899_case_files.sql`, AL-2899). No browser role can reach the
bucket `private-files`.

**Adding a file is closed by default, for every kind.** See
[Adding is closed until files can be scanned](#adding-is-closed-until-files-can-be-scanned).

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
call such a file scanned, safe or clean. A page that takes in or offers such a
file says so beside it; Bank activity and Opening balances do at the file field
and above the list of files. Files are always sent as a download, never shown inside a page of
Core.

Between Check and Keep, `readUploadedPrivateFile` gives a feature's server code
the bytes of a checked file and their recorded digest, for example to read the
lines of a statement before it is saved. It asks the feature's `pending` command
first, so only the person who started the upload and still holds the right to add
gets them, and it refuses bytes whose digest is not the recorded one. It never
reads a kept file: `pending` answers only the status of such a file, without its
address, digest or generation. A kept file is read by opening it, which leaves a
record.

The name of a file is kept and comes back in the download. A kind whose names can
hold something private takes a fixed one. `bank_statement` does: banks often put
the account number in the name of an export, so the server names every such file
`bank-statement.csv`, the database refuses any other name, and the page does not
send the one the file has. `opening_evidence` does the same with
`opening-evidence` and the ending of its type, because such a file is often named
after a donor. `sealed_care_file` does too: the store holds the name `case-file`,
and the name people see stands only in the private table of the case.

## Adding is closed until files can be scanned

The accepted texts ask for a malware scan that Asym runs itself before a private
file lane opens: REQ29-P12 and REQ29-D05 in
`openspec/contracts/files-documents.md`, and decision 3 of
`docs/features/imports-migration/docs/adr/0021-overlapping-tickets-wait-for-the-spec-only-the-founder-relaxes-ratified-rules.md`,
which rejects a check of type and size alone. The scanner is task 2.3 of
`openspec/changes/add-files-documents` and does not exist yet.

`UNSCANNED_FILE_UPLOADS_ENABLED` on the admin app is therefore unset. Only the
value `true` opens adding.

- **While it is closed,** `startPrivateFile` and `checkPrivateFile` answer 409
  with the code `file_uploads_closed` before any file command or Storage call.
  This holds for every kind, a later one included.
- **What keeps working:** opening a kept file, the record of openings, and the
  job `file-cleanup`. A file that was already checked when the switch was turned
  off can still be saved until its three hours end.
- Bank activity, Opening balances and the files on a sealed case read
  `filesCanBeAdded` with their data. While it is `false` they offer no upload
  and explain why to people who could otherwise add a file. A case participant
  can still download a kept file. An opening balance that needs a file has to
  wait.
- **What the database does:** nothing different. A person with the right to add
  can still ask it for a record, but only the server issues an upload link and
  only `service_role` can record a check, so no such record can be kept.

Only the owner may set the switch, because it relaxes a rule the owner ratified:
"only the founder can relax a founder-ratified clause" (the same decision 3). It
does not make a file scanned: the pages then say that files are type checked,
not scanned.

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

One person has at most 20 uploads in an organization that are not kept and whose
three hours have not ended. A refused upload still counts, because its link still
works. Twenty is enough for a year of monthly statements and some mistakes, and
at 15 MiB each it bounds what one person can leave behind at 300 MiB. The next
one is refused with `too_many_unfinished_uploads`, and the answer says to save
the open uploads or to try again in three hours. AC29-D03-02 asks for a limit:
"Repeated calls cannot mint unbounded grants". The number is Core's own choice.

## The record of openings

Every opening that `tenant_guard.open_file` allows or refuses writes one row in
`public.audit_logs`, in the transaction that answers: who, under which
membership, when, which file, its kind, the purpose, and the refusal if there
was one. The row holds no file name, no address and no link. The roles that
requests and jobs use cannot change or delete it, `service_role` included: the
migration takes that right away, for every row in `public.audit_logs`.

- A refusal is an answer, `{"opened": false, "refusal": "…"}`, and not an error,
  because an error would undo the record. A command must return that answer
  unchanged.
- **Three refusals leave no record**, because `begin_human_command` refuses them
  before `open_file` runs: a caller without a live membership in the
  organization, a staff session that has ended, and an organization that is not
  active. A request without a signed-in person never reaches the command either.
- A command or a route that asks for the kind's read right itself would refuse
  earlier in the same way and add a fourth. It must not: see step 3 of
  "Adding a kind".
- **A kind whose existence is itself confidential keeps its own record.** A line
  in `public.audit_logs` can be read by people who may not know that a sealed
  case exists. So the command that opens a `sealed_care_file` does not call
  `open_file`. It decides for itself, writes the opening in
  `private.sealed_care_log`, in the same transaction, and answers a person
  outside the case as it answers an unknown id. A refusal leaves no line, as for
  the case itself.
- The record proves that Core allowed the opening. It does not prove that the
  bytes arrived or that a person read them.

## Keeping, holds and removal

A kept file cannot be deleted, by anybody, the owner of the database included:
the database answers `no_disposal_rule`. This is so for now, because the function
in which an organization sets its records policies does not exist yet.

- **Who will decide:** the organization's own authorized records actors, not
  Asymmetric.al. Q66-C01 makes these policies "tenant-owned and self-service",
  Q66-C06 says "Authorized tenant records actors can perform supported policy
  work without an Asym approval ticket", and REQ29-E15 is the function for it.
- **How long:** the accepted texts name no period, and REQ29-D12 forbids
  inventing one: "No universal number of years, read-reset clock, global hold
  boolean or unconditional retain-forever fallback is introduced". Until a policy
  exists, a file carries the name of its retention class, without a period.
- **What this stops until then:** an organization with a kept file cannot be
  deleted, and an erasure request that covers a kept file cannot be carried out
  for that file.

The policy function, and the disposal that follows from it, are open work under
AL-2437.

A hold is a row of its own in `private.file_holds`: who placed it, when and why,
and who ended it, when and why. A hold cannot end without a reason. Several holds on one file stand apart. Both
reasons are free text, so they do not belong in a log.

The job `file-cleanup` runs every half hour. It gives up uploads that were
refused or never kept, and deletes their bytes at once and again after the upload
link has ended, because the link can put bytes back. It asks the database before
each deletion, and the database never gives it a file that still has a row, also
when the job's own list is old.

Storage checks the link when an upload begins, not when it ends. The job
therefore looks a last time one day after the three hours, and only then forgets
the address. An upload of 15 MiB that began in the last minute of its link would
have to run slower than about 180 bytes a second to end after that. Core does not
prove that Storage stops such an upload, so its bytes could stay without a record,
and AC29-D03-03 ("recreate an untracked copy after cleanup") stays open for that
case.

## Second copy

`private-files` is on the list of buckets that the second copy covers
([The second copy of stored files](../ops/scale-observability-reliability.md#the-second-copy-of-stored-files)),
for kept files only. That copy is not switched on. A restore through Storage
gives an object a new generation. Opening therefore compares the digest and not
the generation.

## Adding a kind

1. In the feature's migration, insert the row in `private.file_kinds`: the
   capabilities that may add, read and hold, the size limit, the types and the
   name of the retention class. An empty list lets nobody in. The bucket is
   always `private-files` and the limit at most its 15 MiB, so that the second
   copy covers every kind.
2. Add the same rule to `FILE_KINDS` in `packages/api/src/files/kinds.ts`. A test
   compares both, in both directions.
3. Write the feature's own commands. Each starts with
   `tenant_guard.begin_human_command`, names its kind itself and never takes the
   kind from the caller. The `open` command calls `begin_human_command` without a
   capability, and neither it nor its route asks for the kind's read right:
   `open_file` does, and records a refusal. Asked earlier, the refusal would leave
   no record. The one exception is a kind whose existence is confidential (see
   "The record of openings"): its command records each opening in the feature's own
   log. `start`, `pending` and `open` take `p_file_name`,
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
