# Tasks

## 1. Batch API

- [x] 1.1 The batch API accepts `resend_receipt` only and answers 400 to every
      other action before any write.
- [x] 1.2 Processing closes a stored batch of another action without acting,
      with the reason and follow-up task behaviour that operation had before.
- [x] 1.3 A rows-only migration closes every running batch of another action,
      ends its open items and opens a follow-up task for each running item.

## 2. Verification

- [x] 2.1 Unit tests for the route and processing, and a real-stack suite for
      the migration.
- [x] 2.2 `bun run openspec -- validate restrict-contribution-batches-to-receipt-resend --strict`
      and `bun run verify:openspec-deltas` pass.

## 3. Acceptance

- [ ] 3.1 Owner reviews the change and it merges; archive after release.
