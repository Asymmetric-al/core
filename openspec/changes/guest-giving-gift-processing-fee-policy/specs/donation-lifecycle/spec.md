# Delta for Donation Lifecycle

## ADDED Requirements

### Requirement: Guest Giving Cover-Fees Use Gift Processing-Fee Policy

Guest Giving `POST /api/donate` MUST take the donor-entered gift as allocation lines in integer cents, never a client-grossed charge.

Every clause in `openspec/contracts/donation-lifecycle.md#contract-6564d58992083a247894` MUST apply without exception.

#### Scenario: Donor covers estimated card processing costs

- GIVEN a Guest Giving checkout for a $100 gift by card
- WHEN Gift intake receives gift lines that sum to 10000 cents with
  `coverFees: true` and `paymentMethod: "card"`
- THEN the platform charges 10330 cents
- AND the gift lines still sum to 10000 cents, with a separate fee-cover line of
  330 cents

#### Scenario: An organization has its own card rate

- GIVEN an organization that set its card rate to 2.2%
- WHEN a donor pays the fee on a $100 gift by card
- THEN the platform charges 10256 cents
- AND the gift lines still sum to 10000 cents, with a separate fee-cover line of
  256 cents in the organization's Processing Fee Fund

#### Scenario: Checkout says what goes where

- GIVEN a $100 gift by card to one fund, with the fee
- WHEN checkout shows the amounts
- THEN it lists the gift with the name of the fund and $100.00, the card
  processing fee of $3.30 and the total of $103.30
- AND the button and the charge have that same total

#### Scenario: How the choice starts

- GIVEN a checkout link that says nothing about the fee
- WHEN the organization saved no answer, or chose that donors pay the fee unless
  they take it off
- THEN the choice starts ticked
- AND it starts empty where the organization chose that donors can add the fee
- AND there is no choice and no fee where the organization chose that donors
  don't pay it, whatever the link says

#### Scenario: The answer or the rate changes while a donor looks at checkout

- GIVEN a checkout page that shows the fee of a new gift
- WHEN the organization stops offering the fee, or saves another card rate, and
  the donor then pays
- THEN the request MUST return `409` with the present answer and rate
- AND no gift and no payment request is created
- AND the page shows the new total before the donor can pay again

#### Scenario: A monthly gift already runs

- GIVEN a monthly gift that a donor started with the fee
- WHEN the organization saves another answer or another card rate
- THEN the amount of that monthly gift does not change

#### Scenario: A donor changes a running monthly gift after the fee is no longer offered

- GIVEN a monthly gift of $100 that a donor started with a fee of $3.30
- AND an organization that now chose that donors don't pay the fee
- WHEN the donor raises the gift to $200
- THEN the preview and the saved change both have a fee of $3.30
- AND a request with a higher fee MUST be refused
- AND a lower gift gets the lower fee of the present rate

#### Scenario: A payment has another amount than the pay button

- GIVEN a checkout page whose pay button says $102.56
- WHEN the payment that the donor would confirm is for $103.30, because it was
  started at an earlier rate
- THEN nothing is confirmed
- AND the page shows the total of $103.30 and asks again

#### Scenario: An earlier payment of the same gift may have been paid

- GIVEN a guest whose payment with the fee was never confirmed to them
- WHEN the organization stops offering the fee, and the guest gives the same gift
  again
- THEN checkout first takes up the earlier payment, at its own total
- AND the guest does not pay the same gift twice

#### Scenario: Two people change the setting at once

- GIVEN two staff members who opened the setting at the same time
- WHEN both save an answer
- THEN the first answer is saved
- AND the second is refused, and that person sees the first answer
- AND the second is refused too when their page has read the first answer after
  they began to change theirs

#### Scenario: Donor does not cover processing costs

- GIVEN the same $100 gift by card
- WHEN Gift intake receives `coverFees: false`
- THEN the platform charges 10000 cents
- AND the gift has no fee-cover line

#### Scenario: A request leaves out the fee choice or the payment method

- WHEN `POST /api/donate` receives a body without `coverFees` or without
  `paymentMethod`
- THEN the request MUST be refused with `400`
- AND no gift and no payment request is created

#### Scenario: A client sends its own total or fee

- GIVEN a request for a $100 card gift with `coverFees: true`
- WHEN the body also carries a total or a fee amount of its own
- THEN Gift intake ignores those figures
- AND the platform charges 10330 cents

#### Scenario: A client asks for a payment method that is not enabled

- WHEN `POST /api/donate` receives `paymentMethod: "ach"` or
  `paymentMethod: "wallet"`
- THEN the request MUST be refused with `400`
- AND no gift and no payment request is created

#### Scenario: ACH cap binds near a $620 gift

- GIVEN cover-fees on and ACH
- WHEN Core quotes a $620 gift
- THEN the quoted charge is 62500 cents (gift plus the $5 cap)
- AND a $621 gift is quoted at 62600 cents with the same $5 cap

#### Scenario: Wallet uses the card estimate

- GIVEN cover-fees on
- WHEN Core quotes the same gift for a wallet and for a card
- THEN both quotes have the same charge

#### Scenario: PaymentIntent metadata comes from the recorded gift

- GIVEN Gift intake recorded a gift and its lines
- WHEN the payment request for that gift is created
- THEN its metadata carries the gift amount, the cover choice, the cover amount
  and the payment method, taken from the recorded gift
- AND the metadata names the recorded gift and payment request, and nothing a
  client sends can replace those identities

#### Scenario: A retry sends the stored payment request

- GIVEN a gift was accepted and its payment request was stored
- WHEN the first send fails, or its answer is lost, and the request is sent again
- THEN the amount, fee metadata, payment method and provider idempotency key are
  the stored ones
- AND a later change of the organization's answer or rate does not change that
  request

#### Scenario: A key is reused with a different fee choice

- GIVEN a gift was accepted under a client key with `coverFees: false`
- WHEN the same key arrives with the same gift lines and `coverFees: true`
- THEN the request MUST return `409`
- AND the recorded gift and its stored payment request do not change

#### Scenario: Staff gift entry does not apply cover-fees

- GIVEN a gift that staff enter in Mission Control
- WHEN the server records the gift
- THEN Gift processing-fee policy MUST NOT run on that path
