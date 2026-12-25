# Delta for Donation Lifecycle

## ADDED Requirements

### Requirement: Guest Giving Cover-Fees Use Gift Processing-Fee Policy

Guest Giving `POST /api/donate` MUST take the donor-entered gift as allocation lines in integer cents, never a client-grossed charge.

Every clause in `openspec/contracts/donation-lifecycle.md#contract-f060530ad34ec363dff8` MUST apply without exception.

#### Scenario: Donor covers estimated card processing costs

- GIVEN a Guest Giving checkout for a $100 gift by card
- WHEN Gift intake receives gift lines that sum to 10000 cents with
  `coverFees: true` and `paymentMethod: "card"`
- THEN the platform charges 10330 cents
- AND the gift lines still sum to 10000 cents, with a separate fee-cover line of
  330 cents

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
- AND a later change of the estimated rates does not change that request

#### Scenario: A key is reused with a different fee choice

- GIVEN a gift was accepted under a client key with `coverFees: false`
- WHEN the same key arrives with the same gift lines and `coverFees: true`
- THEN the request MUST return `409`
- AND the recorded gift and its stored payment request do not change

#### Scenario: Staff gift entry does not apply cover-fees

- GIVEN a gift that staff enter in Mission Control
- WHEN the server records the gift
- THEN Gift processing-fee policy MUST NOT run on that path
