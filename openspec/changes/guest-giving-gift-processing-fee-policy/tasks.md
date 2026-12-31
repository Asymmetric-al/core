# Tasks

Tasks marked "Retired" were finished for the first version of this change. #2681
later removed what they built. They stay listed as history and are not evidence
for the amended requirement.

## 1. Core policy

- [x] 1.1 Add Gift processing-fee policy in `packages/api/src/donate/fee-policy.ts`
      (integer cents, exhaustive payment-method switch, client-safe).
- [x] 1.2 Export `@asym/api/donate/fee-policy` for the checkout adapter.

## 2. Gift intake

- [x] 2.1 Gift intake requires `coverFees` and `paymentMethod` and takes the gift
      as lines in cents: the body schema in `donate/guest/intake-handler.ts`. It
      replaced a schema with a dollar `amount` and defaults for both fields.
- [x] 2.2 `POST /api/donate` recomputes the fee and passes it to
      `begin_line_gift` as `p_fee_cover`, next to the gift lines.
- [x] 2.3 PaymentIntent metadata carries the gift amount, cover choice, cover
      amount and payment method from the stored lines, next to the ids of the
      gift and the payment request.

## 3. Checkout adapter

- [x] 3.1 `checkout-client.tsx` quotes through Core. The POST body sends gift
      lines, `coverFees` and `paymentMethod`, never a client gross-up.
- [x] 3.2 `checkout-client.tsx` has no hardcoded Stripe rates, and checkout offers
      a card only. Its cover-fees label is open: see 5.2.

## 4. Verification

- [x] 4.1 Unit tests for Core quotes, the intake body and the checkout POST body.
- [x] 4.2 `bun run openspec -- validate guest-giving-gift-processing-fee-policy --type change --strict` passes.
      Full current-spec and active-change validation remains part of the
      integration gate. Archive this change only after deployment verification.
- [x] 4.3 `guest-intake-handler.test.ts` asserts that `begin_line_gift` gets
      the gift lines and, as `p_fee_cover`, the fee cents Core quotes for them.
- [x] 4.4 ADR-0118, the outbox runbook and
      `docs/guides/features/guest-giving-cover-fees.md` documented the first
      version. #3533 brings the ADR and the guide up to date.
- [x] 4.5 Retired: HTTP replay tests for empty, different and malformed stored
      `fee_extras`.
- [x] 4.6 Retired: proof that a saga retry returned the same PaymentIntent after a
      failed completion write.
- [x] 4.8 Retired: legacy card-cover and ACH-cover retries, and a late
      conflicting quote rejected before claim.
- [x] 4.7 Merge through ordinary repository protections: #1331, merged on
      22 September 2026 as `b391e74dc6`.
- [ ] 4.9 Verify the cover-fees checkout on a hosted deployment. The preview
      install pin this task first asked for is in place: all three app
      `vercel.json` files pin their Bun install.
- [x] 4.10 Retired: the quote check before claim and the frozen `fee_extras` in
      `20261001053404_preserve_donation_saga_fee_replay.sql`.
      `20261201030000_wp8b_contract.sql` dropped that claim function.

## 5. Amendment, 25 December 2026 (#2988)

- [x] 5.1 Check each statement of this change against current code, and replace
      those about a client that omits the fee choice and about stored
      `fee_extras`.
- [x] 5.2 Owner decision: the checkout label or ADR-0118's copy rule
      (`design.md`, open point 1). Settled with the amendment of
      28 December 2026: the label follows the rule.
- [ ] 5.3 Owner decision: open points 2 to 6 in `design.md`. Then turn each
      answer into an oracle law or a stated limit.

## 6. Amendment, 28 December 2026 (#705)

- [x] 6.1 Checkout lists the gift with its purpose, the card processing fee and
      the total. The line has one name wherever a donor reads it.
- [x] 6.2 The organization's setting: table, reader, command, staff route and the
      form on the Payment accounts page.
- [x] 6.3 Checkout and both intakes follow the setting. A fee that is not offered
      any more, or was shown at another rate, is refused before a gift exists.
- [x] 6.4 The reserved fund is called "Processing Fee Fund".
- [x] 6.5 Checkout confirms only the amount on the pay button, and puts an
      earlier payment that may have been paid first.
- [x] 6.6 While donors don't pay the fee, the fee of a running monthly gift can
      only stay or go down.
- [ ] 6.7 Stays in #705: `mandatory`, a setting for ACH, taking the fee off a
      running monthly gift, and the capability `finance:configure_fee_cover` that
      the ticket names and Core doesn't have.
