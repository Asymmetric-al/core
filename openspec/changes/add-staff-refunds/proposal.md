# Add Staff-Initiated Contribution Refunds

## Why

When this change was written, the server route returned 501 and staff could not
initiate a refund in-product. WP8c has since built the execution path for a
posted online gift (#3065): Mission Control requests a full or partial refund,
the server queues it for Stripe, and the signed provider event records the
outcome. It stays off for each organization until that organization has a row in
`private.staff_refund_activation`, and without that row the refund is neither
offered nor accepted (#3347). This change remains the accepted target for that
path until its remaining tasks are proved and it is archived.

## What Changes

- Add staff-initiated refund execution through the Contribution Operations
  Core: request a full or partial refund server-side via Stripe, record the
  provider outcome truthfully, and reflect it across donor and staff surfaces.
- Enforce the granular high-risk gate on execution: `contributions.run_refunds`
  (the starter `Finance` role and the tenant administrator, ADR-0245), a reason,
  and server-side confirmation. Refunds run one gift at a time; there is no bulk
  refund (`restrict-contribution-batches-to-receipt-resend`).
- Offer refund in the UI only where the organization's refunds are activated and
  the user is authorized.

## Impact

- Affected specs: `contribution-operations`
- Affected code: `packages/api/src/admin/contribution-operations/**`
  (posted-change routes), the staff-action migrations, the Stripe refund worker,
  Mission Control UI
- Depends on nothing; complements the shipped refund-reflection path.
