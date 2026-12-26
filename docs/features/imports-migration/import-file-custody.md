# File custody for imports

A People import keeps its file with a file custody owner, and never in Core's
database. The owner stores the bytes and gives the verdict of the File safety
check. It is the `custody` part of `ImportOwners` in
`packages/api/src/admin/imports-migration/import-owners.ts`. Those types say what
the import calls. This page says what each call promises, because a type can't.

No live owner exists yet (#2437, #2606). Whoever connects one keeps every promise
here. The owner in `tests/unit/acceptance/issue-2558/memory-custody.ts` holds the
bytes in memory for the tests. It keeps every promise but one: its `discard` does
not win against a `store` that is still running. It breaks that one on purpose, so
that the tests can prove the import's own second `discard`.

## What each call promises

| Call      | Promise                                                                                                                                                                       |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `store`   | Stores the part from the byte `from` on, and answers how many bytes the file holds now. Storing again at the same place replaces what was there. After `finish` it is refused |
| `finish`  | Seals the file and answers its size, its digest and its generation. It can be repeated, and then gives the same answer. The bytes never change after it                       |
| `discard` | Deletes the bytes of a file that no import took. It wins against a `store` that is still running: no byte of that part stays. It can be repeated                              |
| `verdict` | Says `checking`, `refused`, `infected` or `clean`. A clean verdict names the size, the digest and the generation of the bytes that were checked                               |
| `read`    | Gives the sealed bytes in parts, from the first to the last. A read that breaks off throws, and never ends early: missing bytes would count as changed bytes                  |

Each call names the ministry and the file. The owner answers only for a file of
that ministry.

## What the import does itself

- It checks the import profile and the stated size before the first byte is
  stored, and the sealed size again after `finish`.
- It stores a part only where the last one ended, and discards the file when an
  upload is cancelled. When a part was still being stored, or its request broke
  off, it discards the file once more after that.
- It reads nothing before a clean verdict on exactly the sealed size, digest and
  generation. It asks for the verdict again before every later read, and compares
  the digest while it reads.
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

## Not here yet

- **A file that is found harmful after it was read.** The live scanner's work
  (#2606) decides whether it checks files again, and what an import does then.
- **The deletion of files and of unfinished uploads** (#2555, part B). It needs a
  live custody, because a file counts as deleted only after custody says that it
  is gone. Until then a row of `public.imports_migration_uploads` stays for each
  file whose bytes custody may still hold.

## When an import or its file is gone

- The Retention sweep deletes a draft and leaves its upload rows. They no longer
  name an import, and nothing that came out of the file is left in them: no name,
  no example and no column heading. An upload that was still being sent is ended,
  and its page says that the import can't be found.
- When an import takes another file or is confirmed, an upload that somebody left
  unfinished is ended too, and its name is removed. The row stays, because custody
  may still hold the parts that arrived.
- Before Confirm, each step asks custody for the verdict. A file that custody no
  longer has is `refused`, and the page says that it didn't pass the safety check
  and asks for another file.
- After Confirm, the import reads only the rows the check stored. A file that is
  deleted or found harmful then changes nothing about it.
