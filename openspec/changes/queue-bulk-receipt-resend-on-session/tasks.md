# Tasks

## 1. Batch API

- [x] 1.1 The batch API calls `public.request_receipt_resends` once on the
      caller's session and hands one event per queued receipt to the worker
      after the response, in sends of at most 100.
- [x] 1.2 The processing route, the TypeScript batch processor and the
      selection, identity, preview, result and action-catalog modules are
      deleted.
- [x] 1.3 The screen sends the bulk resend once and reports queued receipts.
- [x] 1.4 A rows-only migration closes every running receipt resend batch.
- [x] 1.5 The batch route's service-role allowlist entry and gate ceiling row
      are removed.

## 2. Verification

- [x] 2.1 Unit tests for the route, the hand-off and the screen, and a
      real-stack suite for the command and the migration.
- [x] 2.2 `bun run openspec -- validate queue-bulk-receipt-resend-on-session --strict`
      and `bun run verify:openspec-deltas` pass.

## 3. Acceptance

- [ ] 3.1 Owner reviews the change and it merges after one production release
      has carried the receipt resend worker; archive after release.
