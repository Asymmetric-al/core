# Tasks

## 1. Refund execution

- [x] 1.1 Wire a Stripe refund provider behind the posted-change routes in the
      Contribution Operations Core; the route no longer returns 501 (WP8c,
      #3065).
- [x] 1.2 Record the provider outcome truthfully (pending/final), never
      overstating finality before webhook-confirmed truth (WP8c, #3065).

## 2. Gating and bulk

- [ ] 2.1 Enforce `contributions.run_refunds` + reason + server-side
      confirmation on refund execution. The enforcement is built (#3065).
      Remaining: give the capability to the starter `Finance` role, as ADR-0245
      rules; today only the tenant administrator holds it (#2983).
- [ ] 2.2 Bulk refunds run per-record through the single-action contract with
      preview and confirmation, as a background batch.
      Superseded by `restrict-contribution-batches-to-receipt-resend`: no bulk refund; refunds run one gift at a time.

## 3. UI honesty

- [x] 3.1 Stop advertising refund as available while unwired; show it only when
      the execution path is live and the user is authorized. An organization's
      row in `private.staff_refund_activation` is that switch (#3347).

## 4. Verification

- [ ] 4.1 Integration + E2E: authorized staff refund executes and reflects
      across surfaces; unauthorized staff are rejected server-side.
- [ ] 4.2 `bun run openspec -- validate --all --strict` passes;
      archive after deployment verification.
