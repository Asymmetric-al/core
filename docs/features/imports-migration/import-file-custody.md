# File custody for imports

A People import keeps its file with a file custody owner, and never in Core's
database. The owner stores the bytes and gives the verdict of the File safety
check. It is the `custody` part of `ImportOwners` in
`packages/api/src/admin/imports-migration/import-owners.ts`. Those types say what
the import calls. This page says what each call promises, because a type can't.

No live owner exists yet (#2437, #2606). Whoever connects one keeps every promise
here. The owner in `tests/unit/acceptance/issue-2558/memory-custody.ts` holds the
bytes in memory for the tests. It checks upload state separately from deletion
so the tests can exercise late writes even when deletion fails. It can't show
that a real store enforces these rules.

## How a file is sent

The browser sends the file straight to the store, in parts of 4 MiB (4,194,304
bytes). Core never receives the bytes. Its route takes and answers JSON only.

1. The page starts the upload, and then asks Core for the next part.
2. Core checks the person's right and the upload. It asks the owner to `take` what
   has arrived, and records that count. Then it asks for one `place`.
3. The page sends exactly that part to the address it got, and asks again. It asks
   whether or not the store answered, because only Core's count says what arrived.
4. When every byte is counted, Core asks the owner to `finish`.

The page sends to an address only when it is a signed upload address on Core's own
Storage, in the bucket `staff-import-files`. It sends no cookie and follows no
redirect. A part may take 15 minutes, and an answer of Core 2 minutes. The page
shows only the bytes that Core counted.

After a lost connection the page can retry with the same open file. If sign-in
expires, the page stops sending. Even if the same person returns while a part is
being read or sent, they must choose **Continue sending**. The page then asks
Core for current progress before sending more. This works while the page still
has the chosen file. A reload or a new choice starts over, even for a file of
the same name and size.

## What each call promises

| Call      | Promise                                                                                                                                                                                                                                                                                                   |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `take`    | Reads back the part that arrived at the open place, measures it, and adds it to the file. Answers how many bytes the file holds now. A part of another length is never added, and its place is given up. It can be repeated, and never adds a part twice                                                  |
| `place`   | Opens the one place for the bytes from `from` on, and answers its address. The same place is given until its bytes arrived. Answers `arrived` when bytes are there that weren't taken or counted, and `closed` after sealing or closure. The first complete part at a place stays: nothing can replace it |
| `finish`  | Seals the file and answers its size, its digest and its generation. It can be repeated, and then gives the same answer. The bytes never change after it, and no place is given                                                                                                                            |
| `verdict` | Says `checking`, `refused`, `infected` or `clean`. A clean verdict names the size, the digest and the generation of the bytes that were checked                                                                                                                                                           |
| `read`    | Gives the sealed bytes in parts, from the first to the last. A read that breaks off throws, and never ends early: missing bytes would count as changed bytes                                                                                                                                              |

Each call names the ministry and the file. The owner answers only for a file of
that ministry. The store must check that the place is still open for the current
upload, draft revision and offset. Cancellation, confirmation, replacement or
deletion must stop new writes immediately, including late parts sent to a
previous address. The store must accept a storage hold for an upload even
before its first byte arrives and confirm that it is held.

## What the import does itself

- It checks the import profile and the stated size before the first place is given,
  and the sealed size again after `finish`.
- It checks Prepare again after waiting for custody, before recording progress,
  giving out an address or attaching a file. It checks the draft revision while
  the upload is receiving. If another tab changed the draft, the person must
  start again. A repeat request for a completed upload can still recover the
  result without starting a second read. A repeated start or last part hands
  the pending request back to the dispatcher while it is still unsent.
- It gives a place only where the counted bytes end. When the owner answers
  `arrived` or `closed`, it looks once more, and never oftener in one request.
- Cancel and automatic closure end the upload in the database. They never
  delete bytes. The Retention sweep lists unfinished uploads 24 hours after
  they started. Only the sweep may delete files, under the Legal hold guard.
- It ends the upload when the owner holds fewer bytes than were counted.
- It reads nothing before a clean verdict on exactly the sealed size, digest and
  generation. It asks for the verdict again before every later read, and compares
  the digest while it reads. The preview rejects any change it detects without
  reading the whole file because custody keeps sealed bytes fixed and the plan
  checks the full digest.
- It proves an Excel file before it opens it, because the reader has to look at the end
  of the file first. It reads the whole file into memory, up to 50 MB, stops at the
  recorded size, and compares the digest. Only then does it give the bytes to the
  [XLSX reader](xlsx-reader.md). What the reader holds beside the file is limited by
  `workbook.maxHeldBytes`, 268 MB. The read job as a whole took at most 321 MB
  in our [measurement](parser-qualification.md#the-read-job-of-a-people-import).
- While it reads a workbook it checks whether renewal is due after each group and
  about once a second while waiting for the next group or the sheet list. The keeper
  renews after half the 120-second lease. If renewal fails the reader stops at the
  next block and closes the iterator. The job cannot publish a finished read.
- The page asks for the first rows with the displayed upload ID and sheet number.
  A mismatch refreshes the import. The database also checks the read revision when
  returning those rows.
- Replacing a file on the same import keeps prior row decisions for rows whose
  content is unchanged, whatever the format, and shows "What changed". Another
  sheet is different data: when the chosen sheet has a different name than the
  sheet of the plan that was reviewed last (and both have a sheet name), no row
  decision is carried and "What changed" is not shown. Going back to the first
  sheet asks again. A replacing workbook whose chosen sheet keeps the same name
  keeps those decisions.

## When the person loses the right

Core stops counting, giving places and attaching the file. Ending the upload
also requires permission. One part can still arrive at an earlier address while
the upload remains open. Only a fresh authorized request can reconcile those
bytes and continue. Otherwise they stay with the unfinished upload until cleanup.

## Not here yet

- **A file that is found harmful after it was read.** The live scanner's work
  (#2606) decides whether it checks files again, and what an import does then.
- **Live deletion.** For a discarded draft, the sweep must verify that the
  exact generation of the file is gone. The custody call
  `private.remove_discarded_import_file` returns false until the owner connects
  it. Only a transaction in the local test database supplies a working double.

## When a draft ends

- A person with Prepare can discard a draft at its current revision. The daily
  sweep discards a draft after 14 days without a saved change, even in report-only
  mode. A rename counts as a change. Reading the draft and retrying an earlier
  save leave the date alone. The list and draft show the date in the ministry's
  time zone from seven days ahead.
- The sweep waits while a Legal hold applies, during the first 24 hours of an
  open upload, or while the file or plan is being checked or awaiting a retry.
- Discard ends an open upload and removes the file name, examples and column
  headings from the draft. The page keeps the time, reason, staff history and
  counts. It no longer offers a way to read the file, edit the plan or confirm it.
- A Legal hold still covers every upload, including replaced and unfinished
  files. The sweep checks the hold, the deletion settings and its lease before
  asking custody to remove a finished file. It keeps the upload record unless
  custody confirms absence. An unfinished upload keeps its own 24-hour clock.

## Other changes to a file

- When an import takes another file or is confirmed, an upload that somebody left
  unfinished is ended too, and its name is removed. The row stays, because custody
  may still hold the parts that arrived.
- Before Confirm, each step asks custody for the verdict. A file that custody no
  longer has is `refused`, and the page says that it didn't pass the safety check
  and asks for another file.
- After Confirm, the import reads only the rows the check stored. A file that is
  deleted or found harmful then changes nothing about it.
