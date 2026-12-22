## 1. Base

- [x] 1.1 Add the kind registry, the file record, the removal queue, the private bucket and the guarded commands, with rollback, grants and generated types. Prove them on real Postgres.
- [x] 1.2 Add the shared server code for upload, check, download and cleanup, and the half-hour job, with unit tests.
- [x] 1.3 Prove upload, refusal, access and deletion on real Auth, PostgREST and Storage.

## 2. First use

- [x] 2.1 Add staff documents: table, commands, routes, page and navigation entry, with tests.

## 3. Verify

- [x] 3.1 Replay the migrations as superuser and with hosted defaults, run the rollbacks, and run the gates for grants, policies, locks and privileged clients.
- [x] 3.2 An independent security review approved the three new names in `CALLER_MEDIA_STORE_ALLOWED_EXPORTS` on condition of the session and object checks, which are in.
- [x] 3.3 Fix what two reviews found: only Core's own session client and only the asked-for object, Storage failures as 503, a repeat after a lost answer, focus and field errors on the page, and tests for the lease, a right that ends during a command and Storage policies.
