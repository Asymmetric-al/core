# File custody for imports

A People import keeps its file with a file custody owner, and never in Core's
database. The owner stores the bytes and gives the verdict of the File safety
check. It is the `custody` part of `ImportOwners` in
`packages/api/src/admin/imports-migration/import-owners.ts`. Those types say what
the import calls. This page says what each call promises, because a type can't.

No live owner exists yet (#2437, #2606). Whoever connects one keeps every promise
here. The owner in `tests/unit/acceptance/issue-2558/memory-custody.ts` holds the
bytes in memory for the tests. It keeps the promises too, so it shows how the page
and the commands behave. It can't show that a real store keeps them.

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

A lost connection or a new sign-in goes on with the same file while the page stays
open. A reload or a new choice begins again, even for a file of the same name and
size: neither proves that it is the same file.

## What each call promises

| Call      | Promise                                                                                                                                                                                                                                                                                                      |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `take`    | Reads back the part that arrived at the open place, measures it, and adds it to the file. Answers how many bytes the file holds now. A part of another length is never added, and its place is given up. It can be repeated, and never adds a part twice                                                     |
| `place`   | Opens the one place for the bytes from `from` on, and answers its address. The same place is given until its bytes arrived. Answers `arrived` when bytes are there that weren't taken or counted, and `closed` after `finish` or `discard`. The first complete part at a place stays: nothing can replace it |
| `finish`  | Seals the file and answers its size, its digest and its generation. It can be repeated, and then gives the same answer. The bytes never change after it, and no place is given                                                                                                                               |
| `discard` | Deletes the bytes of a file that no import took, and closes the file, also when it had no place yet. A part that is still on its way, or is sent later to an address given before, isn't kept. It can be repeated                                                                                            |
| `verdict` | Says `checking`, `refused`, `infected` or `clean`. A clean verdict names the size, the digest and the generation of the bytes that were checked                                                                                                                                                              |
| `read`    | Gives the sealed bytes in parts, from the first to the last. A read that breaks off throws, and never ends early: missing bytes would count as changed bytes                                                                                                                                                 |

Each call names the ministry and the file. The owner answers only for a file of
that ministry. An address gives no right by itself: it works only while its place
is open.

## What the import does itself

- It checks the import profile and the stated size before the first place is given,
  and the sealed size again after `finish`.
- It gives a place only where the counted bytes end. When the owner answers
  `arrived` or `closed`, it looks once more, and never oftener in one request.
- It discards the file when an upload is cancelled. When that failed, the next
  request for this upload discards it again.
- It ends the upload when the owner holds fewer bytes than were counted.
- It reads nothing before a clean verdict on exactly the sealed size, digest and
  generation. It asks for the verdict again before every later read, and compares
  the digest while it reads.

## When the person loses the right

Core then counts nothing more and gives no place. It doesn't end the upload, because
ending it needs the same right. One part can still arrive at an address given
before. It is never counted or read, and it goes with the unfinished upload.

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
