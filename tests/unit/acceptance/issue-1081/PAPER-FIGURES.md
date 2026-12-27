# Two payouts, worked out by hand

Written on paper before the code, for issue #1081. The tests read these amounts from
`payout-story.ts`. If a test and this page disagree, the code is wrong.

All amounts are US dollars. The payment provider's fee on each gift is part of the
facts, not a formula.

## The gifts

| Gift | Amount | Clean water | School meals | Teacher training |  Fee | Net after the fee |
| ---- | -----: | ----------: | -----------: | ---------------: | ---: | ----------------: |
| 1    | 100.00 |       60.00 |        40.00 |                  | 3.20 |             96.80 |
| 2    |  50.00 |             |              |            50.00 | 1.75 |             48.25 |
| 3    |  40.00 |             |        40.00 |                  | 1.46 |             38.54 |
| 4    |  25.00 |       25.00 |              |                  | 1.03 |             23.97 |
| 5    |  80.00 |       24.99 |              |            55.01 | 2.62 |             77.38 |

After the first payout, 10.00 of gift 1 is given back. Giving takes it from the
gift's lines by their weight: 6.00 from Clean water, 4.00 from School meals.
Gift 4 is disputed and lost: 25.00 go back, and the provider keeps 15.00 for it.

## The first payout: gifts 1, 2 and 4, and a fee of its own of 2.00

| Fund             | Gifts |
| ---------------- | ----: |
| Clean water      | 85.00 |
| School meals     | 40.00 |
| Teacher training | 50.00 |

- Funds together: 85.00 + 40.00 + 50.00 = 175.00.
- Fees: 3.20 + 1.75 + 1.03 = 5.98 on gifts, and 2.00 of its own, so 7.98.
- Paid out: 175.00 − 7.98 = **167.02**.
- The same from the net amounts: 96.80 + 48.25 + 23.97 − 2.00 = 167.02.

## The second payout: gifts 3 and 5, the refund and the dispute

| Fund             | Gifts | Refund | Dispute | Share |
| ---------------- | ----: | -----: | ------: | ----: |
| Clean water      | 24.99 |  −6.00 |  −25.00 | −6.01 |
| School meals     | 40.00 |  −4.00 |         | 36.00 |
| Teacher training | 55.01 |        |         | 55.01 |

- Funds together: −6.01 + 36.00 + 55.01 = 85.00.
- Fees: 1.46 + 2.62 = 4.08 on gifts, and 15.00 for the dispute, so 19.08.
- Paid out: 85.00 − 19.08 = **65.92**.
- The same from the net amounts: 38.54 + 77.38 − 10.00 − (25.00 + 15.00) = 65.92.

## Both together

- Clean water 78.99, School meals 76.00, Teacher training 105.01: 260.00.
- Fees: 27.06.
- The bank gets 167.02 + 65.92 = 232.94, and 260.00 − 27.06 = 232.94.

## One cent off

The provider says 65.93 for the second payout and lists the same transactions. They
still come to 65.92, so the payout doesn't add up and the difference is 0.01. A bank
line of 65.93 beside a payout of 65.92 also shows 0.01.
