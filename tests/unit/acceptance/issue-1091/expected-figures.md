# Expected figures: refunds in books in Asym

Worked out on paper before the code (AL-1091, #3702 tasks 5.1 and 6.2). Amounts are in
dollars. A liability or income is written with the sign of its credit balance, so −50.00
means a debit of 50.00. "Clearing" is the money at the payment processor. Every row is
balanced in each Fund. Months count back from today: M−1 is last month.

## Where the amount goes

| #   | Gift, as booked                                           | What happens                             | Liability | Revenue               | Receivable | Clearing                         |
| --- | --------------------------------------------------------- | ---------------------------------------- | --------- | --------------------- | ---------- | -------------------------------- |
| 1   | 100.00 income                                             | refund 100.00                            |           | −100.00               |            | −100.00                          |
| 2   | 100.00 income                                             | refund 30.00                             |           | −30.00                |            | −30.00                           |
| 3   | 100.00 income                                             | refunds 30.00 and 20.00                  |           | −30.00, −20.00        |            | −50.00                           |
| 4   | 100.00 income                                             | refund 100.00 fails                      |           | −100.00, then +100.00 |            | 0.00                             |
| 5   | 100.00 income                                             | refunds 30.00 and 50.00, the first fails |           | −30, −50, then +30.00 |            | −50.00                           |
| 6   | 100.00 conditional, condition not met                     | refund 60.00                             | −60.00    | 0.00                  |            | −60.00                           |
| 7   | 100.00 conditional, 50.00 of the condition met            | refund 60.00                             | −50.00    | −10.00                |            | −60.00                           |
| 8   | 100.00 conditional, condition met                         | refund 60.00                             | 0.00      | −60.00                |            | −60.00                           |
| 9   | 200.00 held for others                                    | refund 200.00 before it is passed on     | −200.00   |                       |            | −200.00                          |
| 10  | 200.00 held for others, passed on                         | refund 200.00                            | waits     | waits                 | waits      | waits                            |
| 11  | 100.00 that pays a promise                                | refund 40.00                             |           |                       | +40.00     | −40.00                           |
| 12  | 100.00 and 3.00 fee cover                                 | refund 103.00                            |           | −100.00, −3.00        |            | −103.00                          |
| 13  | as 7, and the refund fails afterwards                     | return 60.00                             | +50.00    | +10.00                |            | +60.00                           |
| 14  | 100.00 to missionary A in Fund P, A moved to Fund Q since | refund 100.00                            |           | −100.00 in P          |            | −100.00 in P                     |
| 15  | 100.00 restricted, 80.00 of the Fund released already     | refund 100.00                            |           | −100.00               |            | −100.00; the Fund is 80.00 short |
| 30  | 100.00 income, corrected in Giving to 120.00              | refund 100.00, before rules version 8    |           | −100.00               |            | −100.00; the entry keeps 0.00    |

With "its own line for refunds" in the gift rules the revenue column is a debit of 4050
Refunds of contributions instead of 4000 Contributions. The activities show 100.00 of
contributions less 30.00 refunds, 70.00 either way.

## A gift from before the opening

| #   | The opening holds for the gift                                                               | Refund                                                               | Liability   | Revenue in the Fund of the line                                          |
| --- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------ |
| 16  | nothing                                                                                      | 50.00 after the opening                                              |             | −50.00                                                                   |
| 17  | 30.00 conditional                                                                            | 50.00 after the opening                                              | −30.00      | −20.00                                                                   |
| 18  | nothing, gift held for others                                                                | 50.00 after the opening                                              | waits       | waits                                                                    |
| 19  | anything                                                                                     | before it, in Giving at the approval                                 | no release  |                                                                          |
| 20  | nothing                                                                                      | before it, in Giving only afterwards                                 |             | −50.00 in the first open month; a later fiscal year is asked about first |
| 21  | nothing                                                                                      | as 19, in Giving at the very moment                                  |             | as 20: asked, never lost                                                 |
| 29  | the gift itself reached Giving at the approval or later                                      | any, and its return                                                  | waits       | waits until the gift is in the books                                     |
| 42  | 30.00 held for others, for the second line; the first is 50.00 of its own, in the same Fund  | 80.00 after the opening                                              | −30.00      | −50.00                                                                   |
| 43  | 30.00 conditional in Fund X, for the second line; the first is toward a missionary in Fund P | 20.00 of the first and 10.00 of the second                           | −10.00 in X | −20.00 in P                                                              |
| 44  | nothing; the refund is on the opening day in the time zone of the approval                   | on that day; the zone changes afterwards and says the day before     |             | as before the change: −50.00 on the opening day, once                    |
| 45  | anything; the refund is on the day before in the time zone of the approval                   | the day before; the zone changes afterwards and says the opening day | no release  |                                                                          |

## The changes of one gift go in in Giving's order

The next change of a gift is always the earliest one, in the order Giving wrote them, that
fits what stands by then. A later one waits and counts in no month until those before it
are released or go into the same release. So the figures don't depend on the month a person
releases first.

| #   | Gift and its changes, in Giving's order                                                     | Offered first                           | Books at the end                                             |
| --- | ------------------------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------ |
| 31  | 100.00 income; A 100.00 in M−2, A fails in M−1, B 100.00 in M−1                             | A alone, then its return with B         | income −100.00, +100.00, −100.00: nothing of the gift stands |
| 32  | from before the opening, which holds 30.00 conditional; A 50.00 in M−2, B 20.00 in M−1      | A alone                                 | A −30.00 liability, −20.00 income; B −20.00 income           |
| 33  | as 32; A is released and fails in M−2, B 20.00 in M−1                                       | the return alone                        | B −20.00 liability                                           |
| 34  | 100.00 income; 10.00 in M−1, 20.00 in M−2, 30.00 in M−1                                     | the 10.00 alone                         | −10.00, −20.00, −30.00                                       |
| 35  | 100.00 income; A needs a choice of its month, B doesn't                                     | nothing, until a person chooses for A   | both                                                         |
| 36  | 100.00 income; the day of A isn't known, B 20.00                                            | B                                       | −20.00; A waits                                              |
| 37  | from before the opening, which holds refund A; A fails, B 20.00                             | B                                       | −20.00; the return of A waits                                |
| 38  | 200.00 held for others, 160.00 passed on; A 50.00, A fails, B 30.00                         | B                                       | −30.00; A has nothing left, its return nothing to put back   |
| 39  | as 38, and C 30.00 is released before the rest; A 35.00, C fails, B 5.00, all in one month  | the return of C, which makes room for A | then A −35.00 and B −5.00                                    |
| 40  | from before the opening; A 30.00 released, B 20.00, the gift moves to another Fund, A fails | B; the rest waits for its donor terms   | −30.00, −20.00, −50.00; in the new Fund +50.00, +30.00       |
| 41  | 100.00; 101 refunds of 0.10 without a day, then B 20.00                                     | B                                       | −20.00                                                       |

## The accounting date

| #   | Refund happened                     | Its month   | Rules                    | Accounting date                                      |
| --- | ----------------------------------- | ----------- | ------------------------ | ---------------------------------------------------- |
| 22  | 20 M−1                              | open        | any                      | 20 M−1                                               |
| 23  | 20 M−2                              | soft closed | any                      | 20 M−2 when the person may book there, else it waits |
| 24  | 20 M−3                              | hard closed | first open month         | first day of the first open month                    |
| 25  | 20 M−3                              | hard closed | either, a person chooses | chosen with the reason of the release                |
| 26  | 20 M−3                              | hard closed | the accountant decides   | waits                                                |
| 27  | before the date of its gift's entry | open        | any                      | the date of its gift's entry                         |
| 28  | the provider's record holds no day  | −           | −                        | waits, never today                                   |

## The effect outside Asym

A gift of 100.00 and its refund of 30.00 change the same totals in every kind of books:
income 70.00, money at the processor 70.00, nothing else.
