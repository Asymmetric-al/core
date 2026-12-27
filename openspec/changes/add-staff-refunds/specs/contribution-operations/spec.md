# Delta for Contribution Operations

## ADDED Requirements

### Requirement: Staff Can Initiate Contribution Refunds

Staff who hold the `contributions.run_refunds` capability MUST be able to initiate a full or partial refund of a Stripe-backed contribution from Mission Control, executed server-side through Stripe.

Every clause in `openspec/contracts/contribution-operations.md#contract-b77840c4d84b860363db` MUST apply without exception.

#### Scenario: Authorized staff refunds a gift

- GIVEN a staff user with `contributions.run_refunds` requests a partial refund
  with a reason and confirmation
- WHEN the server executes the refund through Stripe
- THEN the platform records the provider outcome and pending/final state
  truthfully and reflects it across donor and staff surfaces
- AND donor-visible history does not overstate finality before the operational
  record supports it

#### Scenario: Staff without the refund capability attempts a refund

- GIVEN a staff user whose resolved capabilities do not include
  `contributions.run_refunds`
- WHEN they attempt to initiate a refund
- THEN the server rejects the action and no refund is executed
- AND UI hiding is not treated as sufficient protection

## MODIFIED Requirements

### Requirement: Stripe Remains Payment Authority For Refund And Provider State

Stripe MUST remain the payment execution and payment-method authority for Stripe-backed contributions.

Every clause in `openspec/contracts/contribution-operations.md#contract-ea2553ce5b88fd276722` MUST apply without exception.

#### Scenario: A provider-confirmed refund is recorded

- GIVEN Stripe confirms a partial refund for a contribution
- WHEN the refund outcome reaches the platform
- THEN the platform records the provider outcome and pending/final state
  truthfully
- AND donor-visible history does not overstate finality before the operational
  record supports it

#### Scenario: Stripe returns an error

- GIVEN Stripe rejects a refund or provider action
- WHEN the staff action returns
- THEN the platform records the failed provider outcome
- AND the staff-facing response includes clear next steps without exposing
  secrets
