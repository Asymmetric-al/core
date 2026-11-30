# Delta for Donation Lifecycle

## ADDED Requirements

### Requirement: Organization-Level Funds Are Ordinary Funds With Explicit Visibility And Restriction Class

Every organization-level fund MUST be an ordinary fund with its own Fund ID, an explicit organization-level kind distinct from missionary and reserved system funds, a three-state public visibility (`listed`, `direct_link_only`, or `hidden`) separate from active or closed status, and a restriction class (`unrestricted` by default, or `purpose_restricted`). Tenant provisioning and backfill MUST create one hidden starter organization-level fund per Legal Entity.

#### Scenario: A new organization is provisioned or an existing organization is backfilled

- GIVEN an organization is provisioned with a Legal Entity or an existing organization has Legal Entities without a starter organization-level fund
- WHEN provisioning or the backfill migration runs
- THEN each Legal Entity receives one active starter organization-level fund with its own Fund ID, organization-level kind, `unrestricted` restriction class, and `hidden` public visibility
- AND that starter fund does not appear on any public giving choice list until authorized staff name and list it

#### Scenario: A donor gives to an explicitly chosen organization-level fund

- GIVEN an active organization-level fund has visibility `listed` or `direct_link_only`
- WHEN a guest or signed-in donor opens checkout for that Fund ID and completes a valid gift
- THEN checkout displays the fund's own tenant-chosen name rather than generic placeholder text
- AND donor-portal giving history and official receipt facts retain that exact Fund ID and fund name

#### Scenario: An organization records a purpose-restricted organization-level fund

- GIVEN an authorized organization administrator creates an organization-level fund
- WHEN no restriction class override is chosen, or when `purpose_restricted` is explicitly selected
- THEN the fund defaults to `unrestricted` when not overridden and persists `purpose_restricted` when selected
- AND reporting and official receipt preparation can rely on the recorded restriction class without backfilling intent later

### Requirement: Closing An Organization-Level Fund Fails Closed Without Silent Redirection

Closing an organization-level fund MUST mark it inactive without deleting it when any gift history exists. Once closed, new checkouts MUST fail closed without redirecting or falling back to another fund, public pages bound to the fund MUST hide their giving action, past gifts and receipts MUST keep that Fund ID, in-flight paid gifts MUST still stage and post, and recurring commitments MUST reuse the fund's active rule and never redirect silently.

#### Scenario: A donor follows a checkout link to a closed organization-level fund

- GIVEN an organization-level fund has been closed (`is_active = false`)
- WHEN a donor opens checkout or submits a donation naming that Fund ID
- THEN the server rejects the gift before any payment intent is created
- AND checkout never silently falls back or redirects the gift to another fund

#### Scenario: An organization-level fund with gift history is closed

- GIVEN an organization-level fund has posted gifts, issued receipts, and one already-paid gift still in flight
- WHEN an authorized administrator closes the fund with a reason
- THEN the fund becomes inactive while deletion of the fund remains refused
- AND historical gifts and issued receipts keep that Fund ID unchanged
- AND the already-paid in-flight gift still stages and posts to that Fund ID

#### Scenario: A recurring commitment targets a later-closed organization-level fund

- GIVEN a recurring commitment (WP12) names an organization-level fund that is later closed
- WHEN recurring eligibility evaluates that closed fund
- THEN the commitment reuses the fund's inactive rule without silently redirecting future renewals to another organization-level fund

## MODIFIED Requirements

### Requirement: A Gift Uses One Or More Exact Allocation Lines

Checkout SHALL represent a gift with one or more immutable allocation lines.
Each line MUST name exactly one valid missionary or fund designation, and the
server MUST reject a line that names neither or both. The allocation set MUST
conserve the payment group's gross amount exactly. Post-donation reallocation
is an append-only staff correction governed by `contribution-operations`, not a
donor-side edit or an in-place rewrite. Active non-hidden funds MUST be chosen
explicitly; no fallback.

#### Scenario: A donation has no valid allocation

- WHEN a donation request arrives with no allocation lines or with an invalid
  line
- THEN the server rejects it before any payment intent is created

#### Scenario: A donor splits one gift between two designations

- WHEN a donor submits two valid allocation lines whose amounts equal the
  payment group's gross amount
- THEN the server records both lines under the same gift and payment group
- AND each line retains stable identity for posting, correction, receipt facts,
  and reporting

#### Scenario: A gift needs to move after settlement

- GIVEN a posted allocation named the wrong fund or missionary
- WHEN its designation or amount must change
- THEN the change happens as an append-only recorded staff correction under
  `contribution-operations`
- AND donor-visible history derives from the corrected truth

#### Scenario: A donor chooses an active non-hidden organization-level fund

- GIVEN an active organization-level fund in the tenant has visibility `listed` or `direct_link_only`
- WHEN a donor submits an allocation line naming that Fund ID
- THEN the server accepts the line with that Fund ID as its exact fund designation
- AND the line stays immutable on staging and posting, subject only to append-only staff correction

#### Scenario: Checkout has no target or names a hidden, closed, or reserved fee-cover fund

- WHEN a checkout or donation request omits a giving target or names a `hidden`, closed (`is_active = false`), or reserved `fee_cover` fund
- THEN the server rejects the request before any payment intent is created
- AND no silent fallback selects an organization-level fund or another designation

### Requirement: Financial Execution Is Pinned To One Exact Legal Entity

A Legal Entity is the organization-owned legal issuer and financial reporting boundary for a gift. Each organization-level fund MUST pin one exact Legal Entity, immutable once any gift or money record names it; multi-entity tenants hold separate organization-level funds per entity, and cross-entity checkouts fail closed before payment groups exist.

Every clause in `openspec/contracts/donation-lifecycle.md#contract-dc94c04915c4c62ff355` MUST apply without exception.

#### Scenario: A tenant changes its default settlement account

- GIVEN an accepted gift is pinned to one Legal Entity and Settlement Account
  Binding
- WHEN the tenant later changes its default processor account
- THEN retries, events, refunds, and reconciliation for the accepted gift
  continue to use the frozen binding
- AND the new default applies only prospectively

#### Scenario: A cart crosses Legal Entities

- WHEN valid allocation lines belong to different Legal Entities
- THEN the server forms separate payment groups for those entities
- AND checkout discloses the charge count, amount, currency, and entity-facing
  meaning before authorization

#### Scenario: An organization-level fund's Legal Entity locks at the first gift

- GIVEN an organization-level fund belongs to Legal Entity A and at least one gift or money record has named that Fund ID
- WHEN an administrator attempts to reassign the fund to Legal Entity B
- THEN the server and database lock refuse the change
- AND moving future giving to Legal Entity B requires a separate organization-level fund pinned to Legal Entity B

#### Scenario: A multi-entity checkout mixes an organization-level fund with another Legal Entity before payment groups exist

- GIVEN separate payment groups are not yet built (ADR-0237) and a tenant has Legal Entity A and Legal Entity B
- WHEN a donor submits allocation lines combining Legal Entity A's organization-level fund with a target on Legal Entity B
- THEN gift intake refuses the checkout before any payment intent is created
- AND neither target crosses Legal Entities inside one charge

#### Scenario: An organization-level fund's Legal Entity has no active Settlement Account Binding

- GIVEN an active listed organization-level fund belongs to a Legal Entity with no active Settlement Account Binding
- WHEN a donor starts checkout for that Fund ID
- THEN checkout fails closed with no provider object created
