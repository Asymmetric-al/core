# File custody for imports

A People import keeps its file with a file custody owner, and never in Core's
database. The owner stores the bytes and gives the verdict of the File safety
check. It is the `custody` part of `ImportOwners` in
`packages/api/src/admin/imports-migration/import-owners.ts`. Those types say what
the import calls. This page says what each call promises, because a type can't.

No live owner exists yet (#2437, #2606). Whoever connects one keeps every promise
here. The owner in `tests/unit/acceptance/issue-2558/memory-custody.ts` keeps them
in memory for the tests.

## What each call promises

| Call      | Promise                                                                                                                                                                       |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `store`   | Stores the part from the byte `from` on, and answers how many bytes the file holds now. Storing again at the same place replaces what was there. After `finish` it is refused |
| `finish`  | Seals the file and answers its size, its digest and its generation. It can be repeated, and then gives the same answer. The bytes never change after it                       |
| `discard` | Deletes the bytes of a file that no import took. It wins against a `store` that is still running: no byte of that part stays. It can be repeated                              |
| `verdict` | Says `checking`, `refused`, `infected` or `clean`. A clean verdict names the size, the digest and the generation of the bytes that were checked                               |
| `read`    | Gives the sealed bytes in parts, from the first to the last                                                                                                                   |

Each call names the ministry and the file. The owner answers only for a file of
that ministry.

## What the import does itself

- It checks the import profile and the stated size before the first byte is
  stored, and the sealed size again after `finish`.
- It stores a part only where the last one ended, and discards the file when an
  upload is cancelled, also when a part was still being stored.
- It reads nothing before a clean verdict on exactly the sealed size, digest and
  generation. It asks for the verdict again before every later read, and compares
  the digest while it reads.

## Not here yet

- **A file that is found harmful after it was read.** The live scanner's work
  (#2606) decides whether it checks files again, and what an import does then.
- **The deletion of unfinished uploads after 24 hours** (#2555).
