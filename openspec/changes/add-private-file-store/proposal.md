## Why

Care, expenses, resources and imports will each need to keep private files. Today Core has separate file paths for images, receipts, email pictures and imports, and none of them can hold a PDF that only some staff may read. Without a shared base each feature would write its own upload, access and deletion rules. Issue #3564 asks for one.

## What Changes

- Add one private file store: a record of every file in Postgres, one private bucket, and shared server code that starts an upload, checks the real bytes, serves a download and deletes.
- Add a registry of file kinds. Each kind names who may add, read and remove it, its size limit and its types. The code and the database hold the same entry, and a test compares them.
- Add a worker that deletes the bytes of removed files and of uploads nobody finished.
- Add the first use: a **Staff documents** page in Mission Control. Tenant administrators add and remove handbooks, policies and forms. Every staff member can download them.

## Capabilities

### New Capabilities

- `private-files`: how Core keeps, checks, serves and deletes a private file, and how a feature adds a kind.

## Impact

Two additive migrations, a new folder `packages/api/src/files`, a new half-hour job, one page and two routes in the admin app. No existing file moves, and no existing bucket, policy or route changes.

Not part of this change: the Files and Documents product (`add-files-documents`), care's stricter rules, and receipt or import files.

Deploy the migrations before the application. To go back, roll back the application first and then run the two companion rollback files. They refuse while files or unfinished deletions remain.
