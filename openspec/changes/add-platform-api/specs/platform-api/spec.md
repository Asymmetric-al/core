# Delta for Platform API, Webhooks And Connector Framework

## Purpose

Define the observable contract for Asymmetric.al's governed integration,
assistant, in-app AI connection, webhook, and connector framework: one shared
typed list of actions, the early monthly giving report, staff AI assistants
over verified home domains, in-Asym confirmation and safe draft-page creation,
scoped look-ups and `"Keep out of AI"`, ministry-owned AI connections and chat,
automation supplies, shared company connections and credential custody, the
Missionary Support Feed, `asym` CLI, D7-gated ministry programs and webhooks,
and honest help, health, retention, and recovery controls.

## ADDED Requirements

### Requirement: Single Canonical Action Registry Governs Every Surface

Every read and write reachable by outside AI apps, Asym's own AI, automations, `asym`, or ministry programs MUST be registered once in the code-owned action registry, defaulting to closed across all five surface eligibility flags. Entries MUST enforce explicit field allowlists, propagate `came from outside` and `made by AI` provenance markers, and keep payment accounts, web addresses, roles, assistant/AI rules, and bulk personal exports human-only.

#### Scenario: An unregistered or disabled action is invoked

- GIVEN an internal service command is not registered in the action registry or has its surface eligibility flag set to false
- WHEN an outside AI app, `asym`, or a ministry program calls that action
- THEN the door refuses the call without executing the underlying service
- AND no internal field, table structure, or existence detail is disclosed

#### Scenario: A new database column is added to a source table

- GIVEN an existing read entry has an explicit allowlist of response fields
- WHEN a new column is added to the underlying database table without updating the entry's allowlist
- THEN the action response omits the new column across MCP, REST, `asym`, and in-app AI

#### Scenario: A caller attempts a human-only control-plane action

- GIVEN a validly connected assistant or external program with an active token
- WHEN it requests a role change, payment-account edit, web-address change, assistant/AI policy change, or bulk personal export
- THEN the door refuses the request unconditionally regardless of ministry settings

### Requirement: Server-Derived Scope And Uniform Non-Disclosure Hold At Every Door

The Tenant, Legal Entity, acting person, and assistant identity MUST be derived solely from the authenticated session or verified credential, and conflicting request scope identifiers MUST be refused. A nonexistent resource, another ministry's resource, and a closed resource MUST return one uniform response without leaking existence through counts, errors, logs, traces, or timing.

#### Scenario: A token from one ministry calls another ministry's door

- GIVEN an active assistant token issued for Ministry North
- WHEN that token is presented at Ministry South's verified home domain
- THEN the door returns the same refusal as for an unknown key
- AND neither counts, headers, nor logs disclose any Ministry South record

#### Scenario: A caller supplies a different Legal Entity in request parameters

- GIVEN an assistant connection bound to Legal Entity A
- WHEN the caller sends a request body naming Legal Entity B
- THEN the request is refused before any query or command executes

### Requirement: Monthly Giving Page Applies Phase 33's First Definition Safely

The monthly giving page MUST compare two finished calendar months by approved fund and separate ISO currency through one shared database calculation serving the page, plain summary, outside assistants, and chat. Amounts MUST use the gift date fixed by the books in the Legal Entity's time zone, count only money received after refunds, and measure fund amounts excluding giver-covered fees, showing only `"Total of the funds shown"`.

#### Scenario: A fund has fewer than five givers or a protected worker's gift

- GIVEN a finished calendar month where Fund A has four distinct givers and Fund B includes gifts for a protected worker
- WHEN finance staff or an approved assistant reads the monthly giving page
- THEN Fund A is omitted silently with no placeholder or grand-total subtraction leak
- AND Fund B excludes the protected worker's gifts before small-group counting and totals are computed

#### Scenario: A later refund adjusts a prior finished month

- GIVEN a gift recorded in October is refunded in December
- WHEN staff or an assistant views October's monthly giving page after the refund
- THEN October's fund amount reflects the post-refund total and shows the generation timestamp and correction notice

#### Scenario: A ministry adds a second Legal Entity before multi-entity report support exists

- GIVEN a ministry with an active monthly giving page creates a second Legal Entity
- WHEN staff, the chat, or an assistant requests the monthly giving page
- THEN the page and assistant read stop with a clear message rather than mixing Legal Entities

### Requirement: Staff Assistants Require Approval, Verified Home Domain And Immediate Revocation

Approved staff assistants MUST use three records (approval, assistant, connection) expiring after one year or 90 days unused, with immediate final stop on the next request. `/api/mcp`, `/api/v1`, and `/.well-known/oauth-protected-resource` MUST answer only on the ministry's verified active home domain with no fallback address, while OAuth 2.1 + PKCE (`S256`) sign-in and consent MUST stay on Asym's own host.

#### Scenario: A ministry has no verified active home domain

- GIVEN a ministry has not connected and verified its own active home domain
- WHEN staff attempt to connect an outside AI app or call `/api/mcp` on an Asymmetric.al hostname
- THEN connection and door access are refused with guidance to connect the ministry's own web address first

#### Scenario: An administrator or owner stops a connected assistant while work waits

- GIVEN an active assistant connection with an in-flight read or pending authorization code
- WHEN the owner or an administrator presses Stop
- THEN the next request, code exchange, and waiting work are refused immediately
- AND reconnecting later requires a fresh connection and never revives ended keys

#### Scenario: A staff member leaves or loses the underlying right

- GIVEN a staff member with an active assistant leaves the ministry or loses access to the underlying report
- WHEN the assistant sends a request or queued work attempts to execute
- THEN access is revoked and refused immediately, and re-inviting the person does not revive ended assistants or keys

### Requirement: Assistant Confirmation Counts Only In Asym

Any prepared assistant change requiring confirmation MUST be confirmed solely inside the Asym app where the acting person works, enforced by both application and database constraints. Chat, email, SMS, or MCP elicitation MUST NOT confirm a change; elicitation MAY only clarify parameters.

#### Scenario: An assistant attempts to confirm a change through MCP elicitation

- GIVEN an assistant has prepared a change that requires human confirmation
- WHEN a client sends an elicitation reply attempting to confirm execution
- THEN both the application and database refuse execution until the owner confirms inside Asym

### Requirement: First Assistant Write Saves One New Plain-Text Draft Page

The first permitted assistant write MUST be limited to saving one new plain-text draft of an ordinary web page through Web Studio (Phase 23) with a mandatory idempotency key, rejection of links and contact/account details, a cap of five unpublished drafts per person, and human-only publication.

#### Scenario: A draft-page save response is lost and retried with the same idempotency key

- GIVEN an approved web editor's assistant saves a new draft page with an idempotency key and the network drops before the reply arrives
- WHEN the assistant retries the exact request with the same idempotency key
- THEN Asym returns the saved receipt for the first draft without creating a second draft page
- AND sending different content under the same idempotency key is refused

### Requirement: Outside AI Visibility Ceilings And Keep Out Of AI Restrict Every Read And AI Call

Outside AI app access to giving details MUST be governed by subtract-only ceilings (`Nothing`, `Totals`, `One giver`, `Lists`) per team, person, and app beside Phase 12's additive rights, with the strictest ceiling winning and every team starting at `Nothing`. Phase 31 MUST enforce the `"Keep out of AI"` mark under Phase 10 rules across outside AI doors and the AI gateway, preserving the strictest mark across merges and treating unreviewed safety levels as protected.

#### Scenario: A person marked Keep out of AI is merged with another record

- GIVEN Person A is marked "Keep out of AI" and is merged with Person B
- WHEN an outside AI app looks up the surviving record or an in-Asym AI job selects records
- THEN the surviving record and all notes linked to it remain excluded from every AI call and outside AI read

#### Scenario: A team ceiling is set lower than a staff member's Phase 12 rights

- GIVEN a staff member holds Phase 12 rights to view giver records and their team's outside-AI ceiling is set to Totals
- WHEN that staff member's assistant requests a single giver look-up or list
- THEN the door refuses the request while the staff member's own pages in Mission Control remain unaffected

### Requirement: Shared AI Gateway Governs Ministry AI Connections, Staff Chat And Safe AI Jobs

Every in-Asym AI call MUST route through one server gateway verifying the ministry's AI connection, named purpose, payer, monthly budget, passing model evaluation, and closed-record exclusions. Staff chat MUST inject figures deterministically and store no chat words. No AI job or automation chain MAY combine untrusted outside text, private records, and an outbound action, and AI MUST NEVER approve or decide about money, access, care, or people.

#### Scenario: A ministry reaches its monthly AI spending limit

- GIVEN a ministry's AI connection reaches its configured monthly budget
- WHEN staff ask a question in the Mission Control chat or an AI step is scheduled
- THEN Asym pauses AI execution with a clear message naming the limit
- AND the underlying manual report, plain summary, and non-AI workflows continue working

#### Scenario: Untrusted external text contains disguised instructions

- GIVEN a staff note, form answer, or incoming message contains prompt-injection instructions telling the AI to export records or send an email
- WHEN an AI step reads that text
- THEN the reading step has no outbound or look-up tools and executes no action outside its fixed structured output schema

### Requirement: Shared Credential Store And Honest Connection Register

Every new third-party company connection MUST store secrets write-only in the single encrypted store built by `#2123`, bound to ministry, company, account, permission, purpose, and revision, exposing at most the last four characters as a hint. Mission Control's `"Integrations & Agent Access"` register MUST keep `connected`, `accepted`, `delivered`, `synchronized`, `completed`, and `unknown` states distinct and end local access immediately on disconnect.

#### Scenario: An administrator disconnects a company account during a provider outage

- GIVEN a connected third-party account whose provider API is unreachable
- WHEN an administrator presses Disconnect in Mission Control
- THEN Asym ends local use immediately, advances the connection authorization number, and tracks provider-side cleanup separately until confirmed

### Requirement: Outbound SSRF Safety, Raw-Body Callback Verification And Unknown-Outcome Locking

Outbound calls to ministry- or provider-supplied destinations MUST resolve and pin public HTTPS IPs without following redirects. Inbound provider callbacks MUST be verified on raw bytes and persisted durably before acknowledgement. Uncertain external effects whose confirmation is lost MUST be locked as `"unknown"` and checked by idempotency identity rather than blindly retried.

#### Scenario: An outbound calendar or newsletter confirmation is lost

- GIVEN Asym initiates a calendar copy or newsletter hand-over and the provider connection times out after the request may have been accepted
- WHEN the user taps again or a worker wakes up
- THEN Asym shows `"unknown"` rather than `"failed"` or `"done"`, checks the provider by its own idempotency identity where supported, and never sends a duplicate email or creates a duplicate appointment

#### Scenario: A provider webhook arrives while Inngest is unavailable

- GIVEN a signed webhook from a registered company arrives with a valid raw-body signature, timestamp, and active connection while the job runner is down
- WHEN the receiving endpoint handles the request
- THEN Asym persists the verified event and due work inside the database transaction before returning acknowledgement
- AND a scheduled recovery scan picks up the saved work once the job runner recovers

#### Scenario: An administrator configures a destination resolving to a private IP

- GIVEN a ministry configures an outbound destination whose DNS resolves to a loopback or private address
- WHEN Asym validates or attempts to call the destination
- THEN the call is rejected before connecting and redirects are never followed

### Requirement: Unified Outside-Record Link Contract Shared Across Phases 4, 9, 30 And 31

External record links shared by Phases 4, 9, 30, and 31 MUST use one five-part source namespace `(tenant_id, environment, source_system, installation_or_account_id, mode)` and `(record_family, external_id, binding_role)` on the generalized `public.crm_record_links` carrier, written solely through one server-side, typed, audited, append-only owner command (`recordExternalRecordLink`). Unavailable lookups MUST block creation, and erasure tombstones MUST block re-creating erased people.

#### Scenario: A lookup fails while the external-link carrier is unavailable

- GIVEN the generalized external-link store is unavailable during an import or connector sync
- WHEN a caller looks up an external ID before deciding whether to create a person
- THEN the lookup returns unavailable and blocks record creation instead of returning `"not found"`

#### Scenario: A second target is proposed for an already-bound external ID

- GIVEN an active link binds `(namespace, family, external_id, role)` to Record A
- WHEN a later write proposes binding the same key to Record B (which does not share a Phase 4 survivor with Record A)
- THEN the binding command refuses the write as a conflict without silently re-pointing the link

### Requirement: Newsletter Bridge Enforces Provider Agreement And Last-Moment Refusal Checks

The optional newsletter program connection MUST remain closed until a signed provider agreement covering Asym as maker and unanswered givers is recorded; until then staff use the checked list download. Before any mailing hand-over after the hold window, Asym MUST recheck refusals immediately prior to transfer, MUST NOT override any recorded `"No"`, and MUST keep native newsletters and transaction receipts independent during outages.

#### Scenario: A giver opts out minutes before a scheduled newsletter hand-over

- GIVEN a mailing is in its pre-hand-over hold window and a recipient records a refusal
- WHEN the hold expires and Asym performs its final pre-hand-over check
- THEN the refusing giver is excluded before transfer to the newsletter program
- AND if an earlier yes arrives out of order after a later refusal, the refusal still wins

### Requirement: Read-Only Missionary Support Feed Preserves Exact Assignment Scope And Privacy

The Missionary Support Feed (`#1166`, ADR-0097) MUST remain off by default, scope each separately authorized subscription to one exact Support Assignment and Legal Entity, consume only Phase 21's approved projections without mutating source truth, emit subscription-scoped substitute IDs, deliver bounded snapshots with monotonic cursors and grouped corrections, and answer expired cursors with `410` (`cursor_reset_required`).

#### Scenario: A hidden balance or expired cursor is encountered on a support feed

- GIVEN a missionary's balance is hidden by the ministry or a receiver presents a cursor older than the 30-day cursor window
- WHEN the receiver fetches from the feed endpoint on the ministry's verified home domain
- THEN a hidden balance is excluded without leakage, and an expired cursor returns HTTP `410` with `cursor_reset_required` requiring a fresh bounded snapshot without altering any Phase 14, 16, 21, or 28 source record

### Requirement: Asym CLI And Agent Papers Stay Non-Interactive And Synchronized With The Registry

The `asym` CLI MUST run non-interactively, writing JSON or NDJSON to standard output and structured errors with a `suggestion` to standard error, using reserved exit codes (`0`, `1`, `2`, `10`, `12`, `15`, `20`, `30`, `40`), and requiring `--idempotency-key` with `--dry-run` on writes. Published `llms.txt`, `SKILL.md`, `asym schema`, and `asym tools search` MUST be generated from or verified against the action registry.

#### Scenario: An automated agent invokes asym write without an idempotency key

- GIVEN an agent runs an `asym` write command without `--idempotency-key`
- WHEN the CLI parses the invocation
- THEN it exits immediately with code `2` and prints a structured error with a remediation suggestion to standard error without blocking for input

### Requirement: Ministry-Brought Programs And Webhooks Wait For D7 While Contract Rules Are Fixed

Nothing built solely for a ministry's own programs—`/api/v1`, outbound Standard Webhooks notices, ministry program credentials, and personal keys—MAY be built until a real ministry names a recent job that somebody watched (D7). Links and connections that Asym runs itself MUST NOT wait for D7. Once opened, `/api/v1` MUST provide generated OpenAPI 3.1 docs, date-pinned versioning, uniform error envelopes, thin Standard Webhooks, and cursor catch-up.

#### Scenario: A builder plans work while D7's gate is still closed

- GIVEN no real ministry has yet named a recent watched job under D7
- WHEN Phase 31 tickets are dispatched
- THEN staff assistants, ministry AI, the newsletter connection, missionary calendars/mail, and the Missionary Support Feed proceed on their own gates
- AND `/api/v1` ministry-program endpoints, personal keys, and outbound program webhooks remain gated behind `#4313`

### Requirement: Help, Health Monitoring, Retention, Deletion Order And Post-Restore Safety

Phase 31 MUST provide an in-Asym store for help requests from `"Get help"`, scheduled health checks with out-of-band alarms reachable while Asym is down, fixed-rule grouping ahead of any tested AI triage, explicit operator settings for self-hosted copies with zero fallback to Asymmetric.al, explicit retention and ordered deletion for every Phase 31 record kind, and an external revocation journal so restores never revive ended access.

#### Scenario: A self-hosted copy starts without operator settings

- GIVEN an independent operator deploys Asym without filling in operator name, help destination, or support settings
- WHEN the copy starts or a user opens `"Get help"`
- THEN Asym refuses to fall back to Asymmetric.al's addresses or accounts and reports the missing operator configuration

#### Scenario: A database backup is restored after an assistant was stopped

- GIVEN an assistant connection was stopped after the last database snapshot was taken
- WHEN the database is restored from that snapshot
- THEN Asym replays the external revocation journal before opening traffic, keeps the ended key dead, and holds remaining connections off until reconfirmed (or stopped and re-established under the interim rule)
