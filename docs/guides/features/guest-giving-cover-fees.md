# Guest Giving cover-fees

Donors can pay the **estimated** card processing fee on top of their gift.
Checkout is a thin adapter. Gift processing-fee policy lives in Core
(`packages/api/src/donate/fee-policy.ts`). Gift intake recomputes charged cents
and never trusts a client total.

This is not tenant processor-cost attribution (ADR-0060).

## The organization decides

Staff with `payments.manage_account` find "Card processing fee" on Mission
Control's Payment accounts page (`/settings/payments`). It is one setting for the
whole organization:

| Answer                                | Checkout                           |
| ------------------------------------- | ---------------------------------- |
| Donors don't pay it                   | No box and no fee                  |
| Donors can add it                     | The box starts empty               |
| Donors pay it unless they take it off | The box starts ticked. The default |

A checkout link with `coverFees=1` or `coverFees=0` says how the box starts,
unless the organization doesn't offer the fee.

"Your card rate" is the percentage of the estimate, above 0 and at most 5%.
Nonprofits often have a lower rate than the default of 2.9%. Saving needs a fresh
proof of identity and a reason, and is audited. If somebody else saved after you
began to change the setting, the page shows their answer and nothing is
overwritten.

The setting is stored in `public.tenant_fee_cover_config`. No row means the
default. `private.checkout_card_fee` is the only reader of the table for checkout.

## Quote schedules (US estimates)

| Method        | Estimate                      | Notes                                        |
| ------------- | ----------------------------- | -------------------------------------------- |
| Card / wallet | The organization's rate + 30¢ | 2.9% by default. Wallet uses the same quote. |
| ACH           | 0.8% capped at $5             | Cap binds near a $620 gift.                  |

These figures are estimates, not Stripe's eventual settlement fee. UI copy
must say that the fee is an estimate and must not claim that 100% of the gift
reaches the field.

## What the donor sees

Just above the button checkout lists where the money goes, for example:

| Line                        | Amount  |
| --------------------------- | ------- |
| Gift to Clean Water Project | $100.00 |
| Card processing fee         | $3.30   |
| **Total**                   | $103.30 |

The box says "Add $3.30 for the card processing fee". A monthly gift says "Total
each month". Giving history, statements and new receipts call the line
"Processing fee".

## One-time guest checkout

For `POST /api/donate`, put the intended gift in `lines`. Each line has an
integer `amountCents` and exactly one of `fundId` or `missionaryId`. Alongside
the lines, send `coverFees` as a boolean and `paymentMethod: "card"`. Both
fields are required even when the donor declines cover. An omitted field or
a different method returns `400`. The [intake schema](../../../packages/api/src/donate/guest/intake-handler.ts)
also requires a request key, the anonymity choice and contact details.

For a $100 card gift, the lines total 10000 cents either way. With cover off,
Core charges 10000 cents. With cover on and the default rate, Core computes an
additional 330 cents and charges 10330 cents. A client-supplied total or fee has
no effect.

With the fee, the page also sends the rate it showed (`cardRateBps`). Without it,
Core takes 2.9%. For a new gift the database compares that rate with the present
setting. If the fee is not offered any more or has another rate, the answer is
`409` (`fee_changed`) with the present setting, and no gift and no payment
request exist. The page then shows the new total and the donor decides again.

When the page reads its configuration again, because the words for a gift changed
or an earlier payment was canceled, it takes over the present setting too. The
fee stays added or left out as it stood. If the page offered no fee until then,
the box starts empty, whatever the link or the donor said before. An earlier gift
that the page takes up again keeps its fee. When the donor's total changes
because of the fee, the notice about the new words or the canceled payment says
so. It says that the ministry no longer asks for the fee only when the setting
says so, not when the setting couldn't be read. A payment that is still open
keeps the amount it was made for.

Before each confirmation the page compares the amount of the payment, as the
server or Stripe gives it, with the total on the button. If they differ, it
confirms nothing, shows the amount of that payment and asks again. If an earlier
payment of the same gift with the other fee choice may have been paid, the page
takes up that one first.

## Storage and retries

`begin_line_gift` records a positive fee cover on its own line, in the reserved
"Processing Fee Fund" of the gift's legal entity. The gift line keeps the whole
gift. The payment request stores the charge and metadata derived from the lines.
A provider retry reuses the original amount, parameters and provider idempotency
key.

A donor retry with the same key and request returns the same gift. A different
request under that key returns `409` (`idempotency_key_reused`). The stored
request stays unchanged. A retry sends the rate of the first try, so a new
setting doesn't get in its way.

## Availability

The policy can quote ACH and wallet but checkout accepts only cards. Monthly
card gifts use the same quote in `packages/api/src/donate/guest/recurring-intake-handler.ts`.
A monthly gift that already runs keeps its amount when the setting changes. When
a donor changes its amount, the fee is worked out at the present rate. While the
organization doesn't ask donors for the fee, it can only stay or go down. If the
setting changed after the donor opened the page, the answer is `409`
(`fee_changed`) and nothing is changed. The page says so, reads the gift again
and shows the new total. A donor can't take the fee off a running monthly gift
yet. They can stop it and start a new one.

Hosted giving remains closed. Staff do not apply this policy. The staff
`POST /api/donations` route was retired and `GET /api/donations` only reads
gifts.

## Related

- [ADR-0118](../../adr/0118-gift-processing-fee-policy-lives-in-core.md)
- [Checkout request, payment and retry design](../../../openspec/changes/guest-giving-gift-processing-fee-policy/design.md#post-contract)
