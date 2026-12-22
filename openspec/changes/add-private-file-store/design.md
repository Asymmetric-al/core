## Context

| What Core has                                                | Why it is not the shared store                                                                                                                                 |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `media_assets`, `/api/media/[assetId]`, bucket `media`       | Images only, rebuilt by an image library. Equal images share one object. Many readers, the public website among them, so one reader rule per kind cannot hold. |
| Receipt files (`receipt-file-store.ts`, `receipt-originals`) | Core writes them itself and keeps them for ever. No upload, no removal. Issue #3563 is changing them.                                                          |
| Import files (`migration-artifacts`)                         | One reader, the import worker. No download. PR #3513 adds their purge.                                                                                         |
| `email-assets`                                               | Public by design.                                                                                                                                              |

None is most of a file store, so this change adds one and reuses their parts: the command lane (`docs/security/tenant-guard.md`), signed uploads whose path the server chose, the anchor view for workers, `isNotStored`, the image signatures, `withOperation`, `useOwnApiDownload`, and `media-store.ts` as the one module that holds the Storage key.

## Goals / Non-Goals

Goals: one base with the rules built in, small enough to read in one sitting, and one real use.

Non-goals: folders, versions, sharing outside staff, previews, scanning for viruses, retention rules, moving existing files, care's own rules.

## Decisions

1. **The database is the truth.** `private.stored_files` holds the organization, kind, name, type, exact size, digest and state. The object path is `<organization id>/<file id>`, computed by the database. It holds no name and no personal data.
2. **A kind is a rule, not a label.** `private.file_kinds` and `packages/api/src/files/kinds.ts` hold the same entry. A file row refers to its kind, so a kind without a rule cannot hold a file. An empty list of people means nobody.
3. **A feature has its own commands.** The store has no command that takes a kind from the caller. `start_staff_document` names its kind inside the database, checks the right to that kind and writes the feature's own row. A right to one kind can therefore not be turned into another.
4. **The browser uploads straight to Storage, through a link that Core issues.** #3561 tested this: the link is bound to one path and cannot read, list, replace or delete. The other way, an insert-only policy with a one-use grant, is stricter and suits care. It is not needed here, because nothing that arrives is a file until Core has checked it.
5. **Core checks the bytes.** Storage trusts the type a browser gives and accepted HTML named as a PDF. So the server reads the object back, compares the exact size, looks at the first and last bytes, and records a SHA-256 digest. Only the server role can record that. A file that differs is refused and deleted.
6. **Every download goes through Core.** The request runs the feature's open command on the reader's own session, and only then does the server read the object. There is no signed download link, so there is none to outlive a right. The answer is always an attachment, with `nosniff`, `no-store` and a policy that lets nothing run.
7. **Written once.** A database trigger refuses any change to a file except uploading → checked → ready. Uploads never overwrite.
8. **"In use" is a foreign key.** A feature refers to `(tenant_id, kind, id)`. The database then refuses to delete a file in use, and refuses a file of another organization or kind.
9. **Deleting a row queues its bytes.** An upload link works for two hours, a fixed setting of the Storage server, and it works again once its object is gone. So the worker deletes at once, and again after the link has ended. The record keeps three hours to be safe. What a used-again link puts there is never readable: its file row is gone.
10. **The worker enters each organization through `tenant_guard.enter`**, as every worker command does. The restore fence of #3560 therefore stops it too. An organization that is stopped does not stop the others: the job goes on and reports a failure at the end. The next run is half an hour later.
11. **No new module holds the privileged key.** `media-store.ts` hands its client to `private-file-store.ts`. The list of functions that request code may import from it (`CALLER_MEDIA_STORE_ALLOWED_EXPORTS`) grows by three: `startPrivateFile`, `checkPrivateFile` and `openPrivateFile`. Each runs the caller's own command first and touches only the object which that command names. The cleanup function is not on the list. A security reviewer should approve these three names.

### Adding a kind

1. Write a migration that adds a row to `private.file_kinds`, and the feature's table with a foreign key to `(tenant_id, kind, id)`.
2. In it, write the feature's start, pending, add, open and remove commands on the shared helpers, with the kind written in each.
3. Add the same entry to `FILE_KINDS` in `packages/api/src/files/kinds.ts`, with the names of three of those commands.
4. Run `bun run db:types`. The build fails while a command is missing, and the real-stack test fails while the two entries differ.
5. Call `startPrivateFile`, `checkPrivateFile` and `openPrivateFile` with the kind from the feature's routes.

### Room for care

A kind names its own bucket, and the worker deletes in the bucket that the record names. Care can add its own bucket, its own list of readers, an insert-only policy with a one-use grant, and its own reader in place of the shared server role. The shared server role can read every object in `private-files`, so care files must not go into that bucket.

## Risks / Trade-offs

- **The server role can read all bytes in the bucket.** This is the same trust that images and receipts have today. The three request functions narrow it by asking the database first.
- **The check looks at the start and the end of a file.** It stops a page from passing as a PDF. It does not find harmful content inside a real PDF. The download headers are the second line.
- **A download passes through Core's server.** Files are limited to 15 MB for that reason. Bigger kinds need a new decision.
- **Checking takes one read of the file.** It is streamed, so memory stays small.
- **The restore fence also works per table.** #3560 puts a trigger on every table that belongs to an organization. `private.stored_files`, `private.file_removals` and `private.staff_documents` need it as well. Whichever of the two changes lands second adds it.
- **A resumable upload leaves parts behind** that no record knows. Core does not offer resumable uploads. If a later kind does, it needs its own cleanup.

## Migration Plan

Both migrations only add. Each is one transaction with a lock limit of five seconds and a read-only check in its header. The second needs the first. The rollback files remove everything except the empty bucket, which only the Storage API may delete.
