# Asym Core: Agent-Native Missions Platform — Implementation Reference

- **Optional background.** It explains the subjects of the [implementation plan](./implementation-plan.md) (revision
  `v63`) in more depth. The plan can be built without it.
- **Not a source of requirements.** What to build, what must hold, who approves and when something is done stands in
  the plan, the [acceptance tests](./acceptance-tests.md) and the [handoff](./implementation-handoff.md). Nothing here
  adds to them or changes them.
- **Look things up.** Search by id or by subject, read one section and go back to work. Ref 1 says how to read it.

## Contents

- **Ref 1. About this reference.** 1.1 How it relates to the plan · 1.2 What is in it · 1.3 How to read it
- **Ref 2. Core today: a map.** 2.1 Schemas, roles and the Data API · 2.2 How a server command is written · 2.3
  Memberships, sessions and capabilities · 2.4 Audit · 2.5 Migrations and the checks that guard them · 2.6 Gifts,
  refunds and recurring giving · 2.7 Receipts · 2.8 Support and inbound mail · 2.9 Member care · 2.10 The mail gateway
  · 2.11 Workflows · 2.12 Files and storage · 2.13 Tenant status, releases and environments · 2.14 Eve and agents in
  the browser · 2.15 Test harnesses · 2.16 The packages this plan builds on
- **Ref 3. The ontology.** 3.1 What exists today · 3.2 What an entry holds · 3.3 A worked example · 3.4 Refusals and
  repair hints · 3.5 What it takes from outside vocabularies · 3.6 How the checks can work · 3.7 Keeping care out ·
  3.8 Reaching agents and people · 3.9 Why it is typed code
- **Ref 4. Agents.** 4.1 The parts and how they meet · 4.2 Grants and their states · 4.3 The database role and the
  shared opening · 4.4 Two tokens · 4.5 Connecting an outside agent · 4.6 The MCP endpoint · 4.7 One action from
  preview to commit · 4.8 Which path an action takes · 4.9 From request to execution · 4.10 Spending limits when
  several agents act at once · 4.11 Readers and refusals · 4.12 Stopping an agent, and the order of locks · 4.13 Which
  Legal Entities · 4.14 The AI switch · 4.15 What the platform really does
- **Ref 5. Member care.** 5.1 Care in Core today · 5.2 Records and how they relate · 5.3 Who may read a row · 5.4 How
  an approval ends by itself · 5.5 Approving a carer · 5.6 Emergency access · 5.7 One answer for missing and not
  allowed · 5.8 Moving today's records · 5.9 A care file from upload to download · 5.10 Care pages that leak nothing ·
  5.11 Crisis records and stewardship · 5.12 Options that were weighed
- **Ref 6. The seal, care mail and Support.** 6.1 Support and mail in Core today · 6.2 The parts and what each may do
  · 6.3 From the request to "Sealed" · 6.4 Settling the journal: one ending only · 6.5 Files: find, copy, read back ·
  6.6 The removal, and a crash at every step · 6.7 Finding the places to clean · 6.8 Hidden means missing · 6.9 Mail
  that arrives · 6.10 Mail that goes out · 6.11 Answers to the mail provider · 6.12 What a seal costs while it starts
  · 6.13 The airlock · 6.14 Replies to Support
- **Ref 7. The outside journal and restores.** 7.1 What one record holds · 7.2 Place and order · 7.3 Writing once, and
  two writers for one key · 7.4 What storage providers do · 7.5 The worker, delays and gaps · 7.6 How a restored
  database notices · 7.7 Replay that only tightens · 7.8 Source intact, source lost, clean shutdown · 7.9 One
  organization while others work · 7.10 Receipts · 7.11 Payment accounts and stopped gifts · 7.12 Memberships, links,
  agent grants and the AI pause · 7.13 Care after a restore · 7.14 The books after a restore
- **Ref 8. Receipts, field accounts and expenses.** 8.1 How a money event moves through Core today · 8.2 One permanent
  economic record · 8.3 One calculation of the deductible amount · 8.4 Reversing every line in a void · 8.5 Choosing
  the receipt layout from the facts · 8.6 The law behind disclosures · 8.7 Checking that no real gift exists · 8.8
  Bringing receipts over if real gifts already exist · 8.9 A support cycle from open to closed · 8.10 A claim from
  photo to reimbursement · 8.11 Reading a receipt with the organization's own key
- **Ref 9. Books of record and releases.** 9.1 The record of which books are current · 9.2 Changing books, step by
  step · 9.3 A named outcome for every open item · 9.4 An opening · 9.5 From a source fact to the books · 9.6 Reading
  back, and results nobody knows · 9.7 One writer for each kind of fact · 9.8 Four cases that cross an opening · 9.9
  Shadow books · 9.10 Leaving Native · 9.11 Releases after a restore · 9.12 What QuickBooks Online and Xero allow
- **Ref 10. The native ledger: rules and postings.** 10.1 The data · 10.2 Letting PostgreSQL keep the balance · 10.3 A
  small chart for the examples · 10.4 Gifts, fees, payouts and disputes · 10.5 Restrictions, transfers, advances and
  deficits · 10.6 Support, agency and payroll · 10.7 Promises, conditions, benefits and gifts in kind · 10.8 Earlier
  years and the wire of `UC20` · 10.9 The standards behind the rules · 10.10 What each entity's CPA settles
- **Ref 11. The native ledger: operations, close and reports.** 11.1 Registers and bank statements · 11.2 Matching and
  reconciling · 11.3 Vendors, bills and payments · 11.4 Tax facts of a payment · 11.5 Organization cards · 11.6 Grants
  paid out, shared costs, assets and budget · 11.7 Closing a period · 11.8 Late facts, reopening and year end · 11.9
  What the statements are made of · 11.10 One small set of books · 11.11 Issuing, reproducing and restating · 11.12
  Permissions, second persons and agents · 11.13 Proving restored books whole · 11.14 Layers of tests · 11.15 Exports,
  and where Core stops
- **Ref 12. The missionary workspace, mail and onboarding.** 12.1 Consent in Core today · 12.2 One decision for each
  message · 12.3 Every donor at an address · 12.4 A newsletter from draft to outcome · 12.5 Public signup · 12.6
  Contacts from a file · 12.7 Resources and audiences · 12.8 A first monthly gift with incomplete history · 12.9 What
  onboarding rests on
- **Ref 13. Leaving, hosting and billing.** 13.1 The archive · 13.2 What Stripe does when an account is disconnected ·
  13.3 Disconnecting in a safe order · 13.4 Leaving out of order · 13.5 Changing agents · 13.6 Running Core yourself ·
  13.7 Metering and billing the organizations that Asym serves
- **Ref 14. Testing aids.** 14.1 The stand-ins, one by one · 14.2 Making a race happen on purpose · 14.3 Planting a
  marker and searching for it · 14.4 Comparing answers byte for byte · 14.5 Sample workloads · 14.6 The fourteen local
  proofs
- **Ref 15. Later work.** 15.1 What would call each accounting item forward · 15.2 Suggested numbers and method for
  the studies
- **Ref 16. Sources**
- **Ref 17. Index of ids**

## Ref 1. About this reference

This file is for an agent or a person who builds from the plan and wants to know more about one subject. Nobody needs
it to do the work.

### Ref 1.1 How it relates to the plan

- The plan says what to build, what must always be true, who approves and when something is done. This file decides
  none of that. Where a subject touches such a point, it names the section of the plan that settles it.
- A worked design in this file is one way to get a result that the plan asks for. Nobody has built these designs in
  Core. Another design that keeps the plan's result is just as good, and a simpler one is better.
- If a sentence here seems to say something other than the plan, the acceptance tests or the handoff, follow them, and
  correct or delete the sentence here.
- This file matches revision `v63` of the plan. When a rule in the plan changes, search this file for the same id and
  correct or delete what no longer fits. Deleting is always safe, because the plan stands without it.

### Ref 1.2 What is in it

- **Facts** about Core, a vendor, a standard or the law. Facts about Core were read at commit `8875c1d981` (22
  December 2026). Core changes every day, so check one before you rely on it. Outside facts name a source from Ref 16.
- **Worked designs** with their data, their steps, their races and their failure cases.
- **Examples** in numbers. An amount that the plan or a test also uses is the same here. Every other amount, limit or
  duration is only an example, unless a source is named.
- **Reasons** behind a rule, where the plan does not already give them.

### Ref 1.3 How to read it

- `§3.5` is always a section of the plan. `Ref 6.2` is always a section of this file.
- Search by id. Ref 17 lists most ids that this file uses, with their places in the plan, here and in the tests.
- A name in plain backticks, such as `support_messages`, exists in Core or comes from the plan, a vendor or a
  standard. A name in italics, such as _`care_case_members`_, was made up for a design. Choose your own names.
- Words such as _must_ and _never_ repeat a rule of the plan, the law, a standard or a vendor. Everything else is a
  suggestion.

## Ref 2. Core today: a map

This chapter answers one question: where in Core do I find this? Everything was read in Core's source at commit
`8875c1d981`. It does not say what a deployed system runs.

### Ref 2.1 Schemas, roles and the Data API

_Plan:_ §3, §3.4(5), `[M-NHI]`.

- **Schemas.** Migrations create `authz` (memberships and who may do what), `private` (tables and helpers that the
  Data API does not serve), `tenant_guard` (commands), `platform` (operator commands, the environment marker,
  migration heads) and `cms` (Payload's tables), beside `public`.
- **What the Data API serves.** `supabase/config.toml` lists `public` and `graphql_public`. The hosted projects have
  their own setting.
- **`tenant_guard`, the role.** It owns the tenant commands. It cannot log in, cannot bypass row security and owns no
  tables. It holds only the column and table rights that each command needs. `docs/security/tenant-guard.md` lists
  them.
- **`cms_owner` and `cms_runtime`.** Payload's two logins, created in `20261117084109_cms_database_roles.sql`. They
  show a server login with a connection limit and no inherited rights.
- **Row security.** Tenant tables have it on and forced, also for their owner. `authz.current_tenant_id()` gives a
  policy the tenant of the request.
- **Not there yet.** There is no role for agents, no login for a journal or seal worker, and no schema for sealed
  care. The OAuth server is off (`[auth.oauth_server]` in `supabase/config.toml`), and Core has no consent page at its
  configured path `/oauth/consent`.

### Ref 2.2 How a server command is written

_Plan:_ §3.4, `[M-NHI]`, `FD-ACCT-13`.

A tenant command usually has three layers.

1. **A route handler** in `packages/api`, wrapped by `withOperation` (`packages/api/src/shared/with-operation.ts`).
   The wrapper checks the login and the active assignment, applies the options `capability`, `freshProof`,
   `tenantAdministrator`, `roleClasses` and `platformOperator`, and hands the handler a database client that carries
   the caller's own token.
2. **A thin wrapper in `public`** that runs with the caller's rights. `runCommand` in `command-rpc.ts` calls it and
   turns database refusals into HTTP answers. `provesRollback` in `command-outcome.ts` tells whether an error code
   proves that nothing was written.
3. **The command in `tenant_guard`,** which runs with the guard role's rights and an empty `search_path`. Its first
   step is an opening that proves who is calling.

#### The openings

- **`tenant_guard.begin_human_command`** takes the tenant and, if wanted, one capability. It refuses a caller who is
  not signed in, has no live or no unambiguous assignment in that tenant, lacks the capability, belongs to an inactive
  tenant, or has a staff session that has ended. It also refuses a request whose header names another tenant. The
  newest body is in `20261205010100_n6_staff_database_gate.sql`.
- **`tenant_guard.begin_eve_operator_command`** opens Eve's commands. It asks for a platform operator with a second
  factor.
- **`tenant_guard.begin_donor_stop_command`** lets a donor stop their own monthly gift while the tenant is suspended.
- **`tenant_guard.own_ministry`** gives a missionary's command the caller's own worker record.
- **People without a membership yet** come in through `tenant_guard.accept_membership_invitation`,
  `start_account_claim` and `redeem_account_claim`.

#### Other callers

- **Workers** have no login token. Their entry points take the id of a stored row and find the tenant from it. See
  "Worker entry points" in `docs/security/tenant-guard.md`.
- **Platform operators** use `withOperatorOperation` and commands in the `platform` schema, which call
  `platform.require_operator()`.
- **`withPlatformOperation`** checks the operator and the second factor, then gives the handler a client with the
  service key. At this commit it accepts the option `freshProof` and does nothing with it. Only `withOperation` calls
  the check.

#### What a new command also touches

`scripts/verify/command-entry-boundaries.mjs` lists every reviewed opening with a reason, and
`scripts/verify/command-capabilities.json` lists the capability keys that a command may name. Rights to execute a
function are recorded in fragments under `docs/security/function-execute-grants/`. `docs/security/tenant-guard.md` has
a section "Adding a human entry point".

### Ref 2.3 Memberships, sessions and capabilities

_Plan:_ §3.2, §3.4, `T04`, `[M-NHI]`.

- **`authz.memberships`** holds one row per role of a login in a tenant: donor, missionary or staff. A staff row has
  one of five sub-roles (finance, mobilizer, development, HR, member care) and a separate administrator flag.
- **`authz.platform_operators`** lists Asym's operators.
- **Capabilities** are code (guide: `docs/guides/architecture/authz-memberships.md`).
  `packages/auth/capabilities/registry.ts` holds the keys, `bundles.ts` says which role holds which, and
  `authz.assignment_capabilities` is the same mapping in SQL. There are no capability tables, so a tenant cannot
  configure them.
- **Care.** `care.access` comes only with the member care sub-role. The administrator flag does not give it.
  `authz.caller_member_care_tenant_ids()` is the form that policies use.
- **Eve.** `eve.manage` is still in the registry, and no bundle holds it.
- **Staff sessions.** `private.staff_sessions` and `private.staff_session_proofs`. `private.staff_session_is_current`
  ends a session 12 hours after sign-in or after 60 minutes without use. `private.require_fresh_staff_proof` asks for
  a recent password or second factor. Functions that read the session id from the token are listed in
  `docs/security/staff-session-claim-review.json`.
- **People and logins.** `public.parties` holds people and organizations, and `public.account_links` ties a login to a
  Party. `public.account_claim_requests` and `public.account_claim_status` belong to claiming an account.
- **Restricted people.** `private.party_restricted` holds a worker's legal name and real place.
  `public.reveal_worker_identity` reads it for a stated reason.

### Ref 2.4 Audit

_Plan:_ §3.4, `GL-005`.

- **`public.audit_logs`** is the general audit table. SQL commands insert their own row in the same transaction as the
  change. `createAuditLogger` in `packages/lib/audit/logger.ts` writes from server code, and `withOperation` passes
  one to each handler.
- **`public.support_audit_log`** is Support's own history. `appendSupportAudit` writes it and throws when it cannot.
  Its `body` and `metadata` columns can hold text about a conversation.
- **Not there yet.** `public.audit_logs` has no column for a grant or a sponsor. Nothing in the source writes to an
  outside journal.

### Ref 2.5 Migrations and the checks that guard them

_Plan:_ §2.2, §6, `BS-05`.

`supabase/migrations/` holds 423 forward migrations at this commit, and undo files whose names start with `rollback_`.
Payload's own migrations are in `apps/admin/src/migrations`.

| Search for                                    | What it checks                                                                                   |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `scripts/verify/supabase-migrations.mjs`      | Replays the whole chain on an empty Postgres. It refuses a database that already has tables.     |
| `scripts/verify/tenant-rls-catalog.mjs`       | Forced row security, policies, tenant keys, function rights, command openings, storage policies  |
| `scripts/verify/field-policy-census.mjs`      | Every column of a classified record has an entry in `docs/security/field-policies/manifest.json` |
| `scripts/verify/migration-expand-only.mjs`    | Removing or narrowing something needs a marker line in the file header                           |
| `scripts/verify/service-role-client-gate.mjs` | Every use of the service key is in `docs/security/service-role-client-allowlist.json`            |
| `scripts/verify/data-boundary-check.mjs`      | App code reaches business data only by the approved routes                                       |

Reviewed exceptions are JSON files in `docs/security/`, such as `rls-deny-by-default-exceptions.json` and
`anon-definer-allowlist.json`. `docs/ci.md` describes each workflow. File dates run ahead of the calendar. The newest
file is `20270255010000_al2671_suspended_donor_stop.sql`, so a new file needs a later number than the newest one on
`develop`.

### Ref 2.6 Gifts, refunds and recurring giving

_Plan:_ §3.6, §2.3, `[M-R1]`, `PW-03`, `UC12`.

- **From payment to posted gift.** `public.payment_observations` keeps what Stripe reported. `public.staged_gifts`,
  with holds and allocations, waits for review. `public.posted_gifts`, `posted_gift_entries` and `posted_gift_lines`
  are the posted record, which commands may only add to.
- **Corrections.** `public.posted_gift_successors` links a gift to what replaced it. The view
  `public.posted_gift_effective_lines` gives the lines after all changes. Staff read it through
  `posted_gift_effective_lines_for_staff`.
- **Requests and approval.** `tenant_guard.request_contribution_change` and
  `tenant_guard.decide_contribution_change_request`, with rules in `public.contribution_approval_policies`. Server
  code is in `packages/api/src/admin/contribution-operations`.
- **Refunds and disputes.** `private.gift_refunds`, `private.posted_refund_reservations`,
  `private.staff_refund_activation` and `public.gift_disputes`.
- **Stripe.** `packages/api/src/stripe`. `payment-events-webhook.ts` takes payment events and `connect-webhook.ts`
  takes account events. `assertStripeTestModeKey` refuses a live key.
- **Accounts and entities.** `public.legal_entities`, `payment_provider_accounts` and `payment_account_bindings`.
- **Recurring gifts.** `public.recurring_groups`, `recurring_lines`, `recurring_line_terms`, `recurring_occurrences`
  and `recurring_provider_ops`. For a card change, look at `tenant_guard.prepare_recurring_pm_setup`,
  `tenant_guard.set_recurring_pm` and `packages/api/src/donor-portal/recurring.ts`.
- **Imports.** `private.import_batches` and its sister tables, the bucket `core-imports`, and
  `packages/api/src/admin/crm/imports`.
- **Exchange rates.** `public.currency_rate_snapshots`.
- **Not there yet.** There is no chart of accounts, journal, period or other ledger table.

### Ref 2.7 Receipts

_Plan:_ §2.3, `[M-R1]`, `VAL-00D`, `T03`.

- **Facts and numbers.** `public.gift_receipt_facts` holds what a receipt states.
  `public.legal_entity_receipt_sequences` gives the next number for an entity.
- **Files.** `public.gift_receipt_files`, the bucket `gift-files`, and `packages/api/src/receipt-files`.
  `private.receipt_file_template` chooses the template. The job is `receipt-file-schedule`, and rendering stays off
  while `RECEIPT_FILE_RENDERING_ENABLED` is not set.
- **Reissue.** `private.receipt_reissues`.
- **Older evidence.** `public.contribution_receipt_snapshots` still exists, and `public.mail_delivery_claim` still
  reads it. §2.3 of the plan names the package that retires it.

### Ref 2.8 Support and inbound mail

_Plan:_ §3.5, §3.7, `T07`, `VAL-00C`.

The path of an inbound message:

1. `packages/api/src/email/webhooks/resend.ts` checks the provider's signature.
2. `public.mail_inbound_store` writes the row in `public.email_inbound_messages`.
3. `packages/api/src/email/inbound-delivery.ts` starts the job through the dispatch table (Ref 2.11).
4. `workflows/functions/inbound-email-processing.ts` fetches the body and the list of attachments from the provider.
   `tenant_guard.inbound_email_record_body` and `inbound_email_record_attachments` record the result.
5. `tenant_guard.inbound_email_route_to_support_hub` turns the message into a conversation. If the route is unclear,
   `inbound_email_ensure_routing_review` leaves it for a person in `public.support_inbound_routing_reviews`.
6. A routing failure is kept by `inbound_email_record_routing_failure`, and staff retry it through
   `support_retry_inbound_routing`. `support_request_inbound_retry` retries only the fetching of the body or the
   attachments.

- **Conversations.** `public.support_conversations`, `support_messages`, `support_message_attachments`,
  `support_contacts`, `support_tickets`, `support_labels` and `support_assignments`. Signed-in users cannot write
  conversations or messages directly.
- **Server code.** `packages/api/src/admin/support-hub`, with reads, mutations, macros, bulk moves (`move-service.ts`)
  and report exports.
- **Other places that can hold a trace of a message.** `public.email_events`, `public.email_send_logs`,
  `public.workflow_dispatch_requests`, `public.support_audit_log` and `public.mission_control_attention_items` are
  worth a look.
- **Not there yet.** Nothing in the source seals a conversation, clears one for agents or marks one as sealed.

### Ref 2.9 Member care

_Plan:_ §3.5, `T04`, `VAL-00A-S1`.

- **Tables.** `public.member_care_activities`, `member_care_goals`, `member_care_private_notes` and
  `member_care_requirements`.
- **Code.** `packages/api/src/admin/member-care`.
- **Not there yet.** There are no cases, carers per case, approvals or emergency access. The only care files are the
  images in Ref 5.1. Access goes by the sub-role for the whole tenant, and only its author reads a private note.

### Ref 2.10 The mail gateway

_Plan:_ §3.7, `VAL-11b`, `VAL-18c`, `ADR-0220`.

- **Sending.** `deliverMail` in `packages/api/src/email/gateway-core.ts`, with `gateway.ts` supplying the real parts.
  `refuseMail`, `withholdMail`, `abandonMail` and `deferMailTarget` are the other ends of a request.
- **State.** `public.email_send_logs`. The functions `public.mail_delivery_open`, `mail_delivery_claim`,
  `mail_delivery_settle` and `mail_delivery_sweep` move a row from request to outcome. A request digest shows whether
  a repeated key carries the same content.
- **Provider events.** `public.mail_delivery_apply_event`. An event that arrives before its send is known waits in
  `private.mail_event_holds`.
- **Consent.** `evaluateEmailConsent` in `packages/api/src/email/consent.ts`. The option `everyDonorAtAddress` looks
  at every donor who shares an address. Suppressions are in `public.email_suppressions` and
  `email_suppression_groups`.
- **Sender settings.** `public.tenant_email_settings`, with keys encrypted by `packages/api/src/email/crypto.ts`.
- **Limits.** `packages/email` retries when the provider answers 429. The inbound job has a throttle. A search finds
  none for sending that all tenants share.

### Ref 2.11 Workflows

_Plan:_ §3.4, `CNS-09`, `VAL-06`.

- **Record first, send second.** `public.workflow_dispatch_requests` keeps each request.
  `packages/api/src/workflows/ledger.ts` writes it and `dispatch.ts` sends the event to Inngest. `recovery.ts` finds
  requests that were recorded and never sent.
- **One worker at a time.** `acquireWorkClaim` in `claims.ts`, with `public.workflow_work_claims`.
- **What an event carries.** `workflowEventEnvelopeSchema` in `events.ts`. The envelope holds references.
- **The jobs** are in `packages/api/src/workflows/functions`. Run them locally with `bun run dev:workflows`.

### Ref 2.12 Files and storage

_Plan:_ §2.3, `T01`, `VAL-00A-S0`.

| Bucket                         | Holds                                                                 | Public                                                             |
| ------------------------------ | --------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `cms-media`                    | Website, ministry and care images, served through Core's media routes | No                                                                 |
| `profiles`, `document-uploads` | Profile and editor images from before that route                      | No, since `20270133010000_media_purge_2b_close_public_buckets.sql` |
| `gift-files`                   | Receipt files                                                         | No                                                                 |
| `core-imports`                 | Import files                                                          | No                                                                 |
| `eve-replay-artifacts`         | Eve's stored runs                                                     | No                                                                 |
| `email-assets`                 | Pictures used in mail                                                 | Yes                                                                |

- **Code.** `packages/api/src/storage`, with one module per kind of file. `issueSignedUpload` and
  `finalizeMediaUpload` show an upload that is checked before it counts.
- **Records.** `public.media_assets` and `public.media_uses`.
- **Not there yet.** There is no separate bucket or table for care files, expense receipts or resources, and no
  scheduled copy to a second store.

### Ref 2.13 Tenant status, releases and environments

_Plan:_ §3.2, §2.2, `VAL-21`, `ADR-0226`.

- **Status.** `platform.set_tenant_status` moves a tenant between active, suspended and closed. Closed is final. It
  refuses to close while gifts, refunds, disputes or provider events are unfinished. A later migration edits the
  stored function in place, so read the migrated database for its full text. The route is
  `packages/api/src/operator/tenant-status.ts`.
- **Locks.** `private.share_lock_tenant` holds the status still while a command works.
- **Environment marker.** `platform.environment` holds `disposable`, `shared` or `production`.
  `scripts/lib/environment-marker.mjs` reads it, and `scripts/db/require-disposable-database.mjs` refuses any other
  value or none. There is no list of hosted test targets in the repository.
- **Releases.** `bun run release:production` runs `scripts/release/production.mjs`. `docs/ops/release-job.md`
  describes the job, which migrates the hosted database and then deploys. `scripts/release/schema-fingerprint.mjs`
  compares a database with a fresh replay. `platform.migration_heads` shows which migrations a database has.
- **Environments.** `docs/ops/environments.md`.
- **Not there yet.** There are no restore fences and no closed-tenant export.

### Ref 2.14 Eve and agents in the browser

_Plan:_ `A8`, `ADR-0241`, `AL-2910`.

- **Eve** is in `packages/api/src/eve` and `packages/eve-runtime`.
- **`AgentBridge`** in `packages/ui/components/primitives/agent-bridge.tsx` lets an agent in the browser work UI
  components that a page allows. Admin uses it in `apps/admin/app/mc-shell.tsx` and in Web Studio.
- **Not there yet.** There is no MCP server for tenants and no table for agent grants.

### Ref 2.15 Test harnesses

_Plan:_ §1A.5, §8.2.

The rules are in `docs/ai/rules/testing.md`. Ref 14 uses these for the stand-ins.

- **`*.realstack.acceptance.test.ts`** runs on a migrated plain Postgres.
  `tests/unit/acceptance/issue-2674/harness.ts` shows how a test acts as a signed-in caller.
- **`*.postgrest.acceptance.test.ts` and `*.localstack.test.ts`** run on the local Supabase stack, through
  `scripts/github/run-local-stack-suites.mjs`.
- **`bun run test:api-contract:up`** starts Postgres with PostgREST alone.
- **Browser** specs are in `tests/e2e`, load scripts in `tests/perf`.

### Ref 2.16 The packages this plan builds on

_Plan:_ §2.1, `AL-2910`.

`docs/audits/core-crm-cms-database-target-architecture.md` says what each package is meant to deliver, and
`docs/audits/core-crm-cms-database-implementation-record.md` tracks them. The record lags behind: it counts `WP12` and
`WP13` as without merged work, while their migrations are in the tree.

| Package          | In the source                                                                                        | Not found in the source                                                                           |
| ---------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `WP2`, `WP4a`    | Memberships, request tenant, command openings, operator list                                         |                                                                                                   |
| `WP3a`           | Provisioning, `platform.set_tenant_status`, Sites and domains                                        |                                                                                                   |
| `WP4b`           | Commands for Support, care, settings and Eve                                                         | Some uses of the service key remain, each listed in the allowlist file                            |
| `WP5`            | Parties, account links, account claims, worker safety fields                                         | Removal of the old columns, such as `missionaries.profile_id`                                     |
| `WP7`            | `public.site_releases`, publishing commands, public readers behind `PUBLIC_RELEASES_ENABLED`         |                                                                                                   |
| `WP8b`, `WP8b-3` | Posting, receipt facts and files, mail gateway and events                                            | Removal of `contribution_receipt_snapshots`                                                       |
| `WP8c`           | Change requests, refunds, disputes, comparison with Stripe                                           |                                                                                                   |
| `WP12`           | Tables, commands and reducers of `20270230010000_wp12_schema.sql` and the files after it             |                                                                                                   |
| `WP13`           | Import tables and commands of `20270240010000_al2686_wp13_contract.sql` and the files after it       |                                                                                                   |
| `WP14`           | Nothing of its own yet. `WP5` brought `private.party_restricted` and `public.reveal_worker_identity` | A clearance right, access grants, a separate log of sensitive reads, country risk                 |
| `WP9`, `WP10`    |                                                                                                      | The journey test, a restore rehearsal, tenant export, erasure of a person, a second copy of files |
| `N5`, `N6`       | Domain onboarding, `private.staff_sessions` and fresh proof                                          |                                                                                                   |
| `N7`, `N8`       |                                                                                                      | Replacing or losing a domain, a release check through a test domain                               |

An empty cell does not say that the package is complete. It means that this reading did not look for gaps there.

## Ref 3. The ontology

This chapter helps someone build and extend `@asym/ontology`. It shows what an entry can hold, a worked example, what
the package borrows from outside vocabularies, and how its checks can work.

### Ref 3.1 What exists today

_Plan:_ §3.1, `OT-08`, `A10`.

_Facts._

- `CRM_IDENTITY_CONCEPTS` in `packages/api/src/crm/identity/concepts.ts` holds the seventeen CRM concepts. Each has
  `id`, `label`, `owner`, `description`, `linkPolicy` and `notSameAs`. `packages/api/src/crm/index.ts` exports it.
- The type `CrmIdentityConceptCoverage` in the same file makes compilation fail when an id has no concept.
  `crm-identity-concepts.test.ts` and `crm-identity-parity.test.ts` in `tests/unit/packages/api/` test the list.
- The owners that entries point to are `CAPABILITY_REGISTRY` in `packages/auth/capabilities/registry.ts`, the
  field-policy manifest in `docs/security/field-policies/manifest.json`, and the database.
  `scripts/verify/command-entry-boundaries.mjs` already reviews how database commands open.

_Worked design._ Move the array and its types into the new package without a change, and let the old file re-export
them. The general list of concepts is a second array that spreads the CRM array and adds to it. The check against the
enum `public.crm_link_entity_type` goes on reading only the first one.

### Ref 3.2 What an entry holds

_Plan:_ §3.1, `OT-01`, `OT-02`, `OT-03`.

_Worked design._ An entry is a plain object. What another part of Core owns appears as a pointer, which is a name that
a check can look up.

| Kind         | Meaning it holds                                                                                                               | Pointers                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| Concept      | Label, definition, one sentence with a counterexample, what it is easily confused with, active or retired with its replacement | Owning system, table, and the column value that picks its rows if several concepts share a table |
| Relationship | Label in both directions, the two concepts, how many of each, whether it has dates                                             | Foreign key or link table                                                                        |
| Role         | Label, definition, and which kind of role it is                                                                                | Where it is stored                                                                               |
| Policy       | One plain sentence that says what it governs                                                                                   | The setting or rule that holds the live value                                                    |
| Action       | Label, description, concept it acts on, whether it reads or changes, the refusals it can give, how to read the result back     | Command, capability keys, policies, and open to agents or for people only with a reason          |

Three details save trouble later.

- **Kinds of role.** It helps to say which of these a role is: granted authority, a formal post, something a person
  was seen doing, a skill, availability, or somebody's assessment. Only the first says anything about access, and its
  entry points to where Core stores that access.
- **All capability keys count.** An action lists every key that it needs. A refund lists
  `contributions.request_corrections` and `contributions.run_refunds`.
- **A policy entry holds no number.** It says that a limit exists and where the live value is kept.

### Ref 3.3 A worked example

_Plan:_ §3.1, `OT-04`, `OT-09`, `BD-23`.

_Example._ The command is Core's. The ids, the wording and the helpers are made up.

```ts
export const partner = defineConcept({
  id: "partner",
  label: "Partner",
  definition:
    "A person, household or organization that supports a missionary financially.",
  counterexample: "A church that works beside a missionary and gives nothing.",
  notSameAs: ["partner_organization", "donor_profile"],
  owner: "asym",
});

export const taskIsAboutPartner = defineRelationship({
  id: "task_is_about_partner",
  from: "missionary_task",
  to: "partner",
  label: "is about",
  inverseLabel: "has task",
  each: { from: "many", to: "zero_or_one" },
});
```

```ts
export const saveTask = defineAction({
  id: "missions.write_task.v1",
  label: "Save follow-up task",
  description: "Creates or changes one task in the missionary's own ministry.",
  concept: "missionary_task",
  effect: "change",
  command: "tenant_guard.write_missionary_task",
  capabilities: [OWN_MINISTRY_KEY],
  callers: { agents: true },
  policies: ["agent_approval_rules"],
  readBack: "missions.read_task.v1",
  refusals: ["invalid_field", "ambiguous_target", "stale", "not_available"],
});
```

`OWN_MINISTRY_KEY` stands for the new capability of `BD-30`, whose name is still to be chosen. Today
`tenant_guard.write_missionary_task` admits only people and checks `partners.add`. The entry gets `agents: true` in
the change that opens the command.

**How the words travel.** The button, the approval card and the tool title all read `saveTask.label`. An MCP tool has
a `name`, a `title`, a `description` and an `inputSchema` (_MCP tools_). The first three can come from the entry. The
version sits in the id because an agent may have stored the name. When the meaning of an action changes, a new version
is safer than an edit.

### Ref 3.4 Refusals and repair hints

_Plan:_ §3.1, `OT-06`, `VAL-18b`, `AG-04`.

_Worked design._ The package has one short catalogue of refusals. Each has a code, a sentence for everyone, a class,
and a template for the hint. The class tells a client what it can do.

| Class           | Example                              | What the caller can do                |
| --------------- | ------------------------------------ | ------------------------------------- |
| Can be repaired | A date is not a date                 | Change the named field and call again |
| Needs a choice  | Two targets fit                      | Ask the person which one              |
| Stale           | The record changed after it was read | Read again, then prepare again        |
| Final           | Not available to this caller         | Stop                                  |

A hint has a fixed shape. `path` names the field in the caller's own input, and `value` repeats what the caller sent.

```json
{
  "class": "repair",
  "code": "invalid_field",
  "message": "The due date is not a valid date.",
  "path": "/due_on",
  "value": "2027-02-30",
  "expected": "A calendar date as YYYY-MM-DD"
}
```

- **Build it from the request only.** The function that makes the hint takes the caller's input and the catalogue
  entry as arguments, and has no database handle.
- **The choice between two targets.** The refusal counts only targets that the caller may see, and says that more than
  one fits. A separate read can list them.
- **The fixed refusal** has one code, one sentence, no path and no value. It covers a target that does not exist, one
  the caller may not reach, and everything about care. `ADR-0240` lists separate exit codes for "not found" and
  "permission denied". The command line can use one of them for all of these cases, so that the code does not reveal
  the difference.
- **Stopping.** A client that gets the same code, path and value twice in a row stops.

### Ref 3.5 What it takes from outside vocabularies

_Plan:_ §3.1, `OT-12`, §1A.7.

_Facts and reasons._ The package borrows ideas and field names. It copies no vocabulary file and runs none of them.

| Vocabulary   | What it is                                             | What the package takes                                                           |
| ------------ | ------------------------------------------------------ | -------------------------------------------------------------------------------- |
| _SKOS_       | W3C Recommendation, 18 August 2009, for thesauri       | One preferred label per thing, other names beside it, and a note on scope        |
| _SHACL_      | W3C Recommendation, 20 July 2017, for checking graphs  | The shape of a report: where, which value, which rule, how serious, a message    |
| _PROV-O_     | W3C Recommendation, 30 April 2013, for provenance      | The thought that an agent acts on behalf of a person, and that both are recorded |
| _W3C ORG_    | W3C Recommendation, 16 January 2014, for organizations | A post exists apart from the person who holds it, and holding it has dates       |
| _Schema.org_ | Terms for public web pages                             | Only for structured data on public pages                                         |

- **W3C ORG.** `org:Site` is a place where an organization works. Core's `public.sites` is a web site. The two do not
  match, and a counterexample can say so.
- **Dates.** PostgreSQL ranges already do what a time vocabulary would. `<<` says that one range lies entirely before
  another, and it also holds when they touch. `-|-` says that they touch (_PostgreSQL ranges_).
- **Schema.org** is licensed under CC BY-SA 3.0 (_Schema.org terms_). Copying its files into the package would bring
  that licence along.

### Ref 3.6 How the checks can work

_Plan:_ §3.1, `OT-10`, `OT-11`, `VAL-17`, `VAL-18a`.

_Worked design._ Three layers find different mistakes.

**1. The compiler.** Ids are literal types taken from the arrays, so an unknown concept or action does not compile.

**2. A test over the arrays.** It needs no database. It looks for two entries of a kind with the same id or label, a
pointer to a missing or retired entry, an unknown capability key, and a relationship whose ends do not exist. For
"every entry is used", it collects the ids that other packages and apps refer to, and adds those that a used entry
points to.

**3. A test against a migrated database.** It looks up every pointer in the PostgreSQL catalog: tables and columns in
`pg_attribute`, foreign keys in `pg_constraint`, commands in `pg_proc`. Then it compares facts:

- the capability keys that a command checks with those in the entry,
- whether the agent role may execute the command with `agents: true`, in both directions,
- the field-policy manifest with the concepts it names.

**No command is forgotten (`OT-11`).** The third test starts from the database and not from the package. It lists
every function that opens as a command, in `tenant_guard` and in `platform`: through any opening of Ref 2.2 or Ref
4.3, or as one that `scripts/verify/command-entry-boundaries.mjs` reviews by name. It loads both entrances of the
package (Ref 3.7), because care commands have entries too. Each command has to appear in an entry, or in a small file
of undecided ones, for example _`scripts/verify/ontology-pending-commands.json`_. Three things make the file honest:

- The test compares the file with the version on the main branch and fails if it grew.
- It also fails when a listed command no longer exists or has an entry by now.
- An undecided command counts as not open to agents.

_Limits of the scan._ It sees database functions only. A change that the server makes by another route is invisible to
it, so it helps to compare with the route handlers that write.

**Labels on screens.** A test renders each button, card and tool and compares its words with the entry. A text search
for the same labels in the apps finds copies.

### Ref 3.7 Keeping care out

_Plan:_ §3.1, `OT-07`, `VAL-18a`, §3.5(1).

_Worked design._ Care entries live behind a second entrance of the package, _`@asym/ontology/care`_. The general
entrance does not import it.

- **Import test.** Start from every file that serves an agent, such as the MCP server, the command line and the list
  of tools. Follow all imports, dynamic ones too. Fail if the walk reaches the care entrance.
- **Nothing hints.** The general entrance gives no total, no "hidden" flag and no gap in numbering. A test searches
  everything it exports, and everything generated from it, for the ids and labels of the care entries. The care side
  runs this test, because the general side has no names to search for.
- **Two tenants (W9).** Create two test tenants from one script and add a sealed case to one of them. Run the same
  list of agent calls against both and compare the complete answers, with generated ids and times replaced by
  placeholders. Include searches, counts and refusals. First prove, as a carer, that the case is really there.

### Ref 3.8 Reaching agents and people

_Plan:_ §3.1, `OT-09`, `AG-03`, `AG-04`, §6 Stage `2B-1`.

_Worked design._ The MCP server offers entries as resources, for example
_`asym://ontology/actions/missions.write_task.v1`_. Two rules keep this in line with discovery. An action is listed
only when the caller may use it now, and a request for any other one gets the fixed refusal. A list that depends on
the caller carries `cacheScope: "private"`, so that no shared cache hands it to somebody else (_MCP caching_).

### Ref 3.9 Why it is typed code

_Plan:_ §7, `OT-12`, `ADR-0134`.

_Reasons,_ beyond those in §7.

- The compiler finds a wrong id while someone types it. A YAML or RDF file would need a loader, a schema and a test to
  get that far.
- Plain objects go into the browser, the server and the command line alike. Nothing is fetched, so nothing can fail to
  load.
- The cost is that new wording needs a release.

## Ref 4. Agents

This chapter holds worked designs for agents: who an agent is, how it connects, how one action runs, how people
approve, how spending stays inside a limit, and how an agent is stopped. Restores are in Ref 7, and clearance of
Support threads in Ref 6.

### Ref 4.1 The parts and how they meet

_Plan:_ §3.4, `[M-NHI]`, `ADR-0240`.

_Worked design._ Every agent here is one that a person brought. The AI features inside Core (`AG-08`) are not agents.
They have no grant and only propose something on a signed-in person's screen.

- _`authz.agent_grants`_: one row per credential, with agent, sponsor, allowed actions, entities, limits, end date,
  state and revision.
- _`authz.agent_grant_budgets`_: what a grant has spent on one day.
- _`authz.agent_staged_actions`_: an action that waits for a person, with Core's preview.
- _`authz.agent_staged_action_approvals`_: one vote per person on it.
- _`authz.tenant_ai_autonomy_policies`_: the tenant's rules for agents, with a revision.

The client sends its token to the organization's endpoint. Core's server checks it, writes a second, internal token
and calls one database function as `asym_nhi`. That function checks everything again under locks, and only then acts.

### Ref 4.2 Grants and their states

_Plan:_ §3.4(5), `AG-10`, `VAL-06`, `BD-30`, `FD-AUTH-01`.

_Worked design._ What an agent may do at a moment is the overlap of four lists: what its sponsor may do now, what the
grant names, what the token carries, and what is open to agents at all. The grant stores capability keys and also
action names from the ontology. A capability that later opens a second command then widens no old grant.

| State       | How it gets there                       | Way back                                          |
| ----------- | --------------------------------------- | ------------------------------------------------- |
| Absent      | The sponsor pauses it                   | The sponsor resumes it                            |
| Suspended   | An administrator stops it               | An administrator lifts it                         |
| Departed    | The sponsor left the organization       | Only a new authorization by the sponsor (§3.4(5)) |
| Compromised | The credential is reported stolen       | None                                              |
| Ended       | The sponsor or an administrator ends it | None                                              |
| Expired     | Its end date passed                     | None                                              |

- **A changed role.** Each membership carries _`authority_generation`_, a value that changes when its rights change
  (Ref 7.12). The grant stores the value it was authorized under. If the two differ, the grant does not work until the
  sponsor authorizes it again. A crash halfway through a departure then leaves nothing open. A later job writes
  _departed_ for the screen.
- **One organization only.** The value belongs to a membership, so grants in another organization go on.
- **Revision.** Every change to a grant's terms or state raises its revision. Spending does not.

### Ref 4.3 The database role and the shared opening

_Plan:_ §3.4(1), §3.4(5), `A4`, `TS-03`, `OT-11`.

_Worked design._ `asym_nhi` cannot log in and inherits nothing. It may execute a named list of functions, and has no
right on any table, view or sequence. A command that is open to both people and agents starts with one shared
function.

```sql
-- tenant_guard.begin_delegable_command(p_tenant uuid, p_action text)
CASE pg_catalog.current_setting('role', true)
  WHEN 'authenticated' THEN
    -- a person: the opening and the locks that this
    -- command uses today, unchanged
  WHEN 'asym_nhi' THEN
    -- an agent: every claim present, tenant from the claim,
    -- then the locks and checks of Ref 4.12
  ELSE
    RAISE EXCEPTION 'Not available' USING ERRCODE = '42501';
END CASE;
```

- **Why the setting and not `current_user`.** These functions run with their owner's rights, so `current_user` is the
  owner inside them. The setting `role` still names the role that the API chose.
- **Core's review of command openings** (`scripts/verify/command-entry-boundaries.mjs`) expects a person's opening, so
  it has to learn this second one.
- **The privilege check** asks PostgreSQL and not the migrations. It runs `has_function_privilege`,
  `has_table_privilege` and `has_any_column_privilege` for `asym_nhi` over all schemas except PostgreSQL's own. This
  also finds rights that came through `PUBLIC`, which gets `EXECUTE` on every new function by default (_PostgreSQL
  privileges_).

**Existing writers.** Some need a change first. `tenant_guard.write_missionary_task` takes no key from the caller, so
a repeated "create" makes a second task. `tenant_guard.create_crm_note` has a key that is unique in the whole tenant.
If the shared path gives that writer a key made from the grant and the caller's key, two callers cannot collide.

**Attribution.** _`acted_by_agent_id`_ sits beside the actor, and the actor stays the person.
`public.mission_control_tasks` allows only `human` and `system` in `created_by_kind`. An agent's task can stay `human`
there and name the agent in the new column.

### Ref 4.4 Two tokens

_Plan:_ §3.4(5), `A2`, `BD-14`.

_Worked design._

|              | Token of the client                                        | Token at the database                                                           |
| ------------ | ---------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Who holds it | The agent's program                                        | Core's server only                                                              |
| Audience     | The endpoint of one organization                           | The database API                                                                |
| Names        | `sub` the person, `act` the agent, `client_id`, the grant  | `role` `asym_nhi`, tenant, agent, sponsor, grant, and the most this call may do |
| Life         | Short, for example 15 minutes (`ADR-0240` allows 15 to 60) | One call, for example 60 seconds                                                |
| Signed with  | A key that the Supabase project does not trust             | A key that it does                                                              |

- **`act`** is an object that identifies the acting party (_RFC 8693_).
- **"The most this call may do"** is the one action with its capabilities, the entity and the amount.
- **No `session_id`.** Without it the internal token cannot pass for a staff session, because
  `private.staff_session_is_current` looks for one in `auth.sessions`.
- **Two keys.** Each token fails the signature check at the other place.

### Ref 4.5 Connecting an outside agent

_Plan:_ §3.4(5), §6 Stage `2B-1`, `BD-14`, `BD-28`, `A2`.

_Facts and worked design._ The steps follow _MCP authorization_.

| Step | What happens                                                                                                                        | Standard                 |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| 1    | The client calls the endpoint without a token. The `401` answer names the resource's metadata, which names the authorization server | RFC 9728                 |
| 2    | It reads the server's metadata. Without `code_challenge_methods_supported` an MCP client must refuse to go on                       | RFC 8414, _MCP security_ |
| 3    | It identifies itself by an id agreed beforehand, a metadata document at an HTTPS address, or registration                           | CIMD, RFC 7591           |
| 4    | It opens the browser with a PKCE challenge, `state`, and `resource` set to the organization's endpoint                              | OAuth 2.1, RFC 8707      |
| 5    | The person signs in and sees the consent page. Agreeing creates the grant                                                           |                          |
| 6    | The client exchanges the code, with the PKCE verifier and the same `resource`, for a token with that audience                       | OAuth 2.1, RFC 8707      |
| 7    | If a call needs a more recent sign-in, the answer is `insufficient_user_authentication` with `max_age` or `acr_values`              | RFC 9470                 |

- **Consent page.** It shows the organization, the client's name, the actions, the limits, the end date and the host
  it returns to, which _MCP security_ requires. Anyone can choose a client name.
- **Stale consent.** The page belongs to one authorization request. The answer is refused when the session has ended,
  or when the client's document or the tenant's allowed clients have changed since.
- **Fetching a client's document** is a request to an address that a stranger chose. This design refuses private
  addresses, connects to the address it checked, follows no redirect, and limits size and time.
- **Refresh tokens.** Each use returns a new one and marks the old one as used in the same transaction. The tests want
  a second use refused, so a client that lost the reply connects again.
- **Registering dynamically** still works in `2026-07-28`, but the specification has deprecated it in favour of
  metadata documents (_MCP registration_).

#### Supabase's OAuth server behind it

_Facts._ An access token from Supabase's OAuth server carries `role: authenticated` and has full access to the
person's data, like an ordinary session's. Custom scopes are not supported (_Supabase OAuth flows_). Its guides
describe no `resource` parameter. A refresh token used again within the reuse interval is accepted, and that interval
is 10 seconds in Core's `supabase/config.toml` (_Supabase sessions_). Nothing in Core looks at the `client_id` claim
today.

If the client held that token, it could call the database API directly as the person, past every command. The plan
forbids that (§3.4).

_Worked design._ Core stands between the two. Supabase's server signs the person in, and its code and tokens end at
Core's server. Core's own page asks for consent, because Supabase skips that step for a client the person approved
before (_Supabase OAuth server_). Core then issues its own code, access token and refresh token, signed as in Ref 4.4.

_Options that do less._ A custom access token hook can change claims, but the documented values for `role` are only
`anon` and `authenticated` (_Supabase token hook_). A `pgrst.db_pre_request` function can refuse tokens with a
`client_id`, but not at Realtime or Storage (_Supabase API security_).

### Ref 4.6 The MCP endpoint

_Plan:_ §3.4(5), §3.4(6), `AG-04`, `AG-07`, `VAL-05`.

_Worked design,_ with the rules of _MCP transport_, _MCP tools_ and _MCP caching_.

- **Browsers.** MCP requires `403` for an invalid `Origin`. This design treats every `Origin` as invalid and sends no
  CORS headers.
- **List of tools.** It holds the actions this caller may use now, in a stable order, each with the approval it needs.
  It carries `cacheScope: "private"` and a short `ttlMs`. Each call is still checked.
- **Waiting for approval is a result and not an error.** It carries an id for the request and the action that reads it
  back.
- **Broken connections.** In MCP, closing the stream cancels the request, but a command that has committed stays
  committed. The client repeats the call with the same key, or reads back.
- **Approval stays out of the protocol.** MCP lets a server ask the user for input through the client. This design
  does not use that for approvals, because the answer would pass through the agent's own program (§3.4(6)).
- **The command line** calls the same server commands. `--dry-run` asks for the preview and `--idempotency-key`
  carries the key (`ADR-0240`).

### Ref 4.7 One action from preview to commit

_Plan:_ §3.4(2), §3.4(3), `AG-05`, `AG-07`, `VAL-18b`.

_Worked design._ Preview and commit are two modes of one function, so they cannot drift apart. Only commit writes.

1. **Open.** The shared opening takes its locks and checks authority.
2. **Look for the key.** If this grant already used it with the same content, return the stored result and stop. With
   other content, refuse.
3. **Resolve the target** by its exact id. A name that fits two records is refused, and the answer asks which one is
   meant.
4. **Compare revisions.** The call carries the revision that the preview showed. If the record has moved on, the
   answer is _stale_.
5. **Decide the path:** run now, or wait for a person (Ref 4.8).
6. **Write** the change, the audit record, any message to a provider as an outbox row, the spending and the stored
   result, all in one transaction.

- **The preview returns a fingerprint** of the action, the target, its revision and the exact change. Commit works it
  out again and refuses if it differs.
- **Authority comes before the key.** A stopped agent gets a refusal also for a key that worked before.
- **Two equal calls at once.** Both insert the key with `ON CONFLICT DO NOTHING`, so the second waits for the first.
  If that commits, the second reads its result in a new statement. If it rolls back, the second goes on.
- **A refused call stores nothing,** so the caller may repair it and use the same key again.

### Ref 4.8 Which path an action takes

_Plan:_ §3.4(5), `AG-02`, `A4`, `BD-15`, §3.6.

_Worked design._ One function decides. If one of the first three rows fits, it settles the question. Of the later
rows, all that fit apply together.

| Question                                                                                                                                     | Path                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Is the action for people only?                                                                                                               | Refused and not listed                 |
| Does it move money outside the grant's limits?                                                                                               | Refused (Ref 4.10)                     |
| Does it change the sponsor's own donor or missionary record in a way that needs a person?                                                    | That person alone, in their own portal |
| Is it in the books or part of an expense claim, and does §3.6 keep a person in it?                                                           | The people that §3.6 names             |
| Is the amount above the dual-approval threshold or in another currency, or does finance policy ask for separate duties or stronger approval? | Two different people                   |
| Is it Tier 3 without both opt-ins, or does finance policy ask for an approval?                                                               | One person                             |
| Do the tenant or the grant ask for approval of this action?                                                                                  | One person                             |
| Anything else                                                                                                                                | Runs at once                           |

_Examples,_ with a threshold of 500.00 U.S. dollars, one approver, and amounts inside the grant's limits.

| An agent wants to                         | Result                                                          |
| ----------------------------------------- | --------------------------------------------------------------- |
| Refund 500.00                             | One person                                                      |
| Refund 500.01                             | Two different people                                            |
| Refund 20.00 euros under a grant in euros | Two different people, because the threshold is in dollars       |
| Cancel its donor's monthly gift           | Runs at once                                                    |
| Raise its donor's monthly gift            | The donor confirms in the donor portal                          |
| Schedule its missionary's newsletter      | The missionary confirms. The Tier 3 opt-in changes nothing here |
| Close a month in the books                | A person, whatever the opt-ins say (§3.6)                       |

- **`private.posted_action_needs_approval` does not fit here.** It answers for people. With one approver it says that
  no approval is needed, because that person acts directly. It also honours checks that the tenant has switched off
  for its people. For an agent, only the setting `no_approval_required` means that finance policy asks for none.
- **Core has no dual-approval threshold yet.** `large_gift_threshold_cents` in `public.contribution_approval_policies`
  is something else. The new one needs an amount and a currency.
- **A policy revision.** A `BEFORE UPDATE` trigger can raise _`contribution_policy_revision`_ on every change to the
  row, whichever writer makes it. The function `private.contribution_approval_policies_auto_posting_version_guard`
  already does this for one setting.

### Ref 4.9 From request to execution

_Plan:_ §3.4(5), `AG-06`, `ADR-0245`, `VAL-00D`, `VAL-00E-S2B1`.

_Worked design._ A prepared action stores the exact change, the preview Core composed, and what it was prepared under:
the grant with its revision, the sponsor's _`authority_generation`_ and entity scope revision, the revision of the
tenant's agent rules and that of finance policy, and the `run` of the database (Ref 7.12).

**It expires by comparison.** The queue and the decision compare the stored revisions with the live ones, and the
grant's end date with the clock. A difference or a passed date means expired. Whoever changes a rule or ends a grant
touches no request.

**The last vote carries out the action.** The decision and its effect commit in one transaction. For a provider, the
effect is the reservation and the outbox row. Core already works like this in
`tenant_guard.decide_contribution_change_request`. After a crash there is either the last vote with its effect, or
neither. AI may be off, because the deciding person runs a person's command, which does not look at the AI switch
(`AG-08`).

**Steps of a decision.** The person opens the preview and gives fresh proof, which `private.require_fresh_staff_proof`
already checks for staff. The command takes its locks, compares the revisions, and checks that this person may
approve. It records the vote. If enough people have voted, it checks the sponsor's rights, the target's revision and
the limits once more and runs the change. If that fails, the whole step rolls back and the screen says why.

**Counting people.** _`private.canonical_human_key`_ turns a login into a person: the Party that
`public.account_links` joins it to, or else the login itself. One request holds one vote per such key. The last vote
works out both keys again and checks that the first voter may still approve, because links and rights can change in
between.

**Who may vote.** For an agent's request the sponsor may cast one vote, except where §3.6 asks for somebody else
(expense claims and the books). For a request that a person made, that person may not, under any of their logins.

#### A refund

1. The agent's command checks both capabilities on the sponsor, the grant and the token, and that the gift belongs to
   the Legal Entity that the call names.
2. It writes a row in `public.contribution_correction_requests`, with the sponsor as the person who asks, and links it
   to _`authz.agent_staged_actions`_. Nothing is reserved and Stripe hears nothing.
3. People decide through `tenant_guard.decide_contribution_change_request`, which stays the only way to decide those
   (§3.4(6)). Today it refuses the login that made the request, compares logins and not people, and acts on one
   decision. It has to compare people for every request. Linked requests need a branch that lets the sponsor vote and
   waits for a second vote where two are needed.
4. The last vote calls `private.reserve_posted_refund` with the request's id as its command id. A second call with the
   same id makes no second reservation. The row in `public.donation_saga_outbox` keeps its own key for Stripe.
5. If Stripe's reply is lost, that row waits as unknown under its original key. The agent reads _not yet known_ until
   Stripe's confirmation arrives or a person settles it.

_Trap._ `private.reserve_posted_refund` itself asks for fresh staff proof. A refund that runs without a person, where
§3.4(5) allows it, cannot give one. That path needs the agent's checks in its place.

### Ref 4.10 Spending limits when several agents act at once

_Plan:_ §3.4(5), `BA-15`. After a restore, see Ref 7.12.

_Worked design._ One row per grant and day holds the sum. One statement checks and adds. Amounts are in the smallest
unit of the grant's currency.

```sql
INSERT INTO authz.agent_grant_budgets AS b (grant_id, day, spent, actions)
SELECT v_grant, v_day, p_amount, 1
 WHERE p_amount <= v_per_action AND p_amount <= v_per_day
ON CONFLICT (grant_id, day) DO UPDATE
   SET spent = b.spent + EXCLUDED.spent, actions = b.actions + 1
 WHERE b.spent + EXCLUDED.spent <= v_per_day
RETURNING spent INTO v_spent;
-- no row returned: refuse, and the whole transaction rolls back
```

- **Why two conditions.** The one after `DO UPDATE` does not run for the first row of a day. Without the first one, a
  single action of 150.00 would pass a daily limit of 100.00.
- **The race.** Two actions of 60.01 meet a limit of 100.00. One inserts. The other waits at the same row, then finds
  that 120.02 is too much and gets no row. The day shows 60.01 used and 39.99 free. A repeat of the winner finds its
  key (Ref 4.7) and changes nothing.
- **When it counts.** Spending counts in the transaction that carries out the action, for a direct one and for an
  approved one. A waiting request uses nothing. If the day has no room when a person approves, the decision is refused
  and the request waits on. A refund that later fails at Stripe still counts for its day.
- **The day** here is the UTC date from the database's clock. The plan does not choose one.
- **Currency.** An amount in another currency cannot be measured against the limit, so this design refuses it.

### Ref 4.11 Readers and refusals

_Plan:_ §3.2, §3.4(2), §3.4(5), `AG-03`, `AG-04`, `VAL-18a`.

_Facts._ `packages/api/src/projection/` already decides which fields a role may see, and its `NhiProjectionContext` is
reserved for agents. `resolveProjection` refuses that variant today.

_Worked design._ An agent reader is a function that takes the sponsor from the grant and applies the sponsor's row
rules and field rules at that moment. It returns named columns, so a new column stays out until someone adds it.

- **The proof.** For each reader and for a staff, a missionary and a donor sponsor, a test reads the same data as the
  sponsor's screen and as the agent. Every row and field of the agent's answer occurs in the sponsor's. Plant rows
  that should be missing, such as another missionary's partner, an uncleared Support thread, and a record linked to
  it. Then narrow the sponsor's access and read again.
- **Pages.** A page has a fixed largest size and continues after the last key. The place marker is bound to the grant
  and the entity scope revision, so an old one stops working when the scope changes. A total counts only what the
  caller may see.
- **Text from others** comes back in fields that are marked as untrusted. Safety rests on the commands, which accept
  no authority from text.

**One refusal.** Look the target up and check access in the same query. "Not there" and "not yours" then take the same
path and give the same answer. Three places leak easily:

- _Constraint errors._ A unique key on an email address tells the caller that somebody has it. Catch the error and
  give the fixed refusal.
- _Order of checks._ Check the form of the input first, whether or not the target exists.
- _Counts and suggestions._ A refusal suggests nothing that the server looked up (`OT-06`).

### Ref 4.12 Stopping an agent, and the order of locks

_Plan:_ §3.4, §3.4(5), `A7b`, `VAL-06`, `VAL-11a`, `VAL-13`.

_Facts and worked design._ `tenant_guard.lock_live_assignment` locks the tenant's row first and then the membership,
both `FOR SHARE`. `tenant_guard.decide_contribution_change_request` then locks the request, and the gift's advisory
lock comes after that. An agent's command can keep that order and add its own locks in between.

1. Tenant, `FOR SHARE`
2. Membership of the sponsor, `FOR SHARE`. In a decision, the deciding person's comes first, then the request `FOR
   UPDATE`, then the sponsor's
3. Grant, `FOR SHARE`
4. AI switch (agent calls only), then the tenant's agent rules, then finance policy, each `FOR SHARE`
5. The target. For a gift, its payment rows and then its advisory lock, as Core does
6. The day's budget row

After the last lock, compare the grant's end date with `clock_timestamp()`. `now()` stands still from the start of the
transaction.

| At the same moment as an agent's action                 | How it ends                                                                                                                              |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Someone ends, pauses or suspends the grant              | Both need the grant's row. Either the stop waits until the action has committed, or the action waits, reads the new state and is refused |
| The sponsor loses a role or leaves                      | The same, at the tenant's or the membership's row                                                                                        |
| The grant expires while the action waits                | Refused by the comparison after the last lock                                                                                            |
| Finance policy, the agent rules or the AI switch change | The same, at that row                                                                                                                    |
| Another donor claims an account                         | Neither disturbs the other. A claim touches neither the sponsor's membership nor the grant                                               |

- **Isolation.** This works in `READ COMMITTED`, where a waiting statement goes on with the newest version of the row.
- **Queued work** stores the grant's id and opens like a new call when it runs. While AI is off, a worker leaves the
  step in the queue and counts no attempt.
- **Provider calls** follow from the outbox after commit. A stop does not call them back.
- **MultiXact ids.** When several transactions share a row lock, PostgreSQL keeps the group under a MultiXact id.
  Every command shares the tenant's row. Below three million free ids PostgreSQL refuses to make new ones (_PostgreSQL
  vacuuming_). `mxid_age(relminmxid)` in `pg_class` shows the age for `public.tenants`, `authz.memberships` and the
  grants.

### Ref 4.13 Which Legal Entities

_Plan:_ §3.4(5), `A7a`, §6 Stage `2A-1`.

_Worked design._ _`authz.assignment_legal_entities`_ joins a staff membership to an entity.
_`legal_entity_scope_revision`_ on the membership rises with every change to that list, through a trigger on the join
table.

- **The automatic assignment** happens under the tenant's lock in its stronger mode, `private.lock_tenant`. Adding an
  entity and adding a staff member both take it, so whichever comes second sees the other.
- **Adding a second entity** changes no assignment. Staff who join from then on get none by themselves.
- **In a grant** the entities are a written list and not "all of mine". The agent reaches those that are also in the
  sponsor's assignments at that moment. A field says whether it reaches non-financial records without an entity, and
  its default is no.
- **In a command** the entity is a parameter. A missing one is refused, and so is one that differs from the record's.

### Ref 4.14 The AI switch

_Plan:_ `AG-08`, `AO-1`, `PR AI-0`, `BA-15`.

_Worked design._ The switch is one row per organization, made by the command that sets the organization up, so there
is always a row to lock.

- **Keep it apart from the agent rules.** If the switch were a column under the same revision, turning AI off would
  expire every prepared request. People may still decide them while AI is off.
- **Where it is read.** In the shared opening on the agent's branch, in one server function that makes the model calls
  of Core's AI features, right before it sends, and in both in-browser bridges. Eve's calls are not among them
  (`AG-08`).
- **For the bridges,** the page mounts `AgentBridge` only when AI is on. Pages that are already open have to hear of a
  change (§3.4(6)).
- **The pause after a restore** is a second row (Ref 7.12). AI runs when the switch is on and no pause is open.

### Ref 4.15 What the platform really does

_Plan:_ §3.4(5), `TS-03`.

_Facts._ `ON CONFLICT` in Ref 4.10 follows _PostgreSQL insert_. The row locks in Ref 4.12 follow _PostgreSQL locking_
and _PostgreSQL isolation_.

- The database API switches to the role in the token's `role` claim, if `authenticator` holds that role (_PostgREST
  authentication_). So `asym_nhi` has to be granted to `authenticator`.
- It allows 30 seconds of clock difference on `exp`. A 60-second token can work for 90.
- It accepts any `aud` unless an audience is configured, so the audience alone does not protect it.
- A Supabase project can import an asymmetric signing key (_Supabase signing keys_), so Core can sign the internal
  token itself. Public keys are cached for minutes, so it helps to publish a new key early.

**What only an experiment can show.** The guides do not say whether a hosted project accepts `asym_nhi` at the
database API, or what Realtime, Storage, Edge Functions and GraphQL do with such a token. An early test (`TS-03`) can
send all five a good token, one without a claim and one that has ended.

**If the hosted API refuses the role,** Core's server can open its own database connection with a login that can do
nothing except become `asym_nhi`. It sets the same claims for one transaction and calls the same functions. A Supabase
restore does not keep such a login's password (§3.5).

## Ref 5. Member care

Where care data sits in Core today, and one way to build the compartment, approvals, emergency access, care files and
care pages. The sealed handoff and care mail are in Ref 6. The outside journal and restores are in Ref 7.

### Ref 5.1 Care in Core today

_Plan:_ §3.5(1), `[M-CARE]`.

**Data**

- `public.member_care_activities`, `public.member_care_goals`, `public.member_care_requirements` and
  `public.member_care_private_notes` come from the migration `member_care_foundation`. The same migration adds the
  care columns to `public.missionaries`: `health_status`, `last_check_in`, `manual_attention` and `health_signals`.
- All four tables point to the missionary with `ON DELETE CASCADE`, so deleting that row deletes care records.
  Activities and private notes point to their author with `ON DELETE RESTRICT`, so that login cannot be deleted.
- Care images are recorded outside the care tables, in `care_purpose` on `public.media_assets` and in
  `care_activity_id` and `care_private_note_id` on `public.media_uses`. `service_role` may read `public.media_assets`.

**Commands and readers**

- Six commands write care: `create_care_thread_post`, `create_care_private_note`, `upsert_care_goal`,
  `log_care_activity`, `upsert_care_requirement` and `set_manual_attention_flag`. The app calls them in
  `packages/api/src/admin/member-care/mutations.ts`.
- `packages/api/src/reads/member-care.ts` calls `member_care_directory_rows` and also reads the tables directly.
- These places test the role alone: the select policies on the four tables, `private.care_image_access`,
  `start_care_media_upload`, `resolve_signed_in_media_tenant` and `authz.caller_member_care_tenant_ids()` with the
  Storage policies on editor images.
- A caller without access gets error `42501`. A missing missionary, goal or requirement gets `P0002` with a message
  that names what is missing.

**Memberships**

- `authz.memberships` is unique on person, tenant, role and staff role, so one person can hold an ordinary staff row
  and a `member_care` row side by side. `authz.memberships_lifecycle()` revives the old row when a role is given
  again.
- `tenant_guard.begin_human_command` refuses a caller who has several live assignments and names none. Once a staff
  member also becomes a carer, each request has to say which assignment it uses. The tenant prefix of the address can
  carry it (`packages/auth/tenant-address.ts`).

### Ref 5.2 Records and how they relate

_Plan:_ §3.5(1), Stage `1A-α`, `ADR-0239`.

All of these live in the `private` schema, because `supabase/config.toml` exposes only `public` and `graphql_public`
through the API, and `service_role` has no `USAGE` on `private`.

- _`care_cases`_: tenant, subject Party, open or closed.
- _`care_case_participants`_: case, person, lead or not, purpose, qualified role, the approval it rests on, start,
  end.
- _`care_case_notes`_ and the goals, activities and files of a case: case, author, content.
- _`member_care_health`_: the care facts that sit on `public.missionaries` today.
- The four older tables, moved: older records, each with the rule that applies to it.
- _`care_access_grant_approvals`_: who proposed whom and who approved it, for which membership or invitation, eligible
  for emergencies or not, when it ended.
- _`care_emergency_access`_: person, subject Party, reason, start, expiry.
- _`care_read_log`_: who read what, when, and under which right.

**Choices**

- **People are recorded by id, with no foreign key to a row that can be deleted.** A cascade would delete care, and a
  restriction would make an erasure fail and so reveal that care exists. The plan rules out both (§3.5(1)).
- **A participant row names the approval it rests on.** When that approval ends, the row stops working. A later
  approval does not silently bring old cases back. When the last participant's approval ends, the case needs a new
  lead, within the limits of §3.5(3).
- **New pastoral and crisis records belong to a case.** The general commands refuse the types `pastoral_note` and
  `crisis_intervention`. `create_care_thread_post` writes a `pastoral_note`, so it needs a case too.

### Ref 5.3 Who may read a row

_Plan:_ §3.5(1), `A3`, `BD-08`, `BD-09`.

Every row asks for a person with a current approval who uses their care assignment. What else it asks depends on the
record.

- _On a sealed case, and every new pastoral or crisis record:_ a live participant row on that case, confirmed under
  the current _`restore_epoch`_ (Ref 7.13).
- _Any other care record:_ nothing more.
- _Older private note:_ the caller wrote it.
- _Older pastoral or crisis record:_ today's reader rule.
- _One person's record in an emergency:_ a live row in _`care_emergency_access`_ for that person.

Whether an approval is current is worked out each time and not stored:

```sql
CREATE FUNCTION private.care_authority_is_current(p_tenant uuid, p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1
      FROM private.care_access_grant_approvals AS a
      JOIN authz.memberships AS m
        ON m.id = a.membership_id AND m.tenant_id = a.tenant_id
     WHERE a.tenant_id = p_tenant AND m.user_id = p_user
       AND a.ended_at IS NULL
       AND m.role = 'staff' AND m.staff_role = 'member_care'
       AND m.is_active AND m.revoked_at IS NULL
       AND a.authority_generation = m.authority_generation
       AND a.restore_epoch = private.care_current_epoch(p_tenant));
$$;
```

Every reader, command, policy and download calls this function. A command calls it again after its last lock wait,
because the approval can end meanwhile.

**Recording reads.** A reader writes to _`care_read_log`_ in the same transaction and returns rows only if that
worked. It has to be a `VOLATILE` function called with `POST`, because PostgREST runs everything else in a read-only
transaction (PostgREST transactions).

### Ref 5.4 How an approval ends by itself

_Plan:_ §3.5(1), `VAL-00A-S1`.

- _`authority_generation`_ is a number on the membership. `authz.memberships_lifecycle()` raises it when the role, the
  staff role, `is_tenant_admin`, `is_active` or `revoked_at` changes, and puts back any value that a caller tried to
  set. An approval holds the number it was given for, so revoking and restoring the same row leaves the old approval
  dead.
- _`restore_epoch`_ is one number for each tenant, and Ref 7 says what raises it. A missing row reads as the first
  epoch. No trigger on `public.tenants` is needed.
- An unrelated change, such as a new entity scope, leaves both numbers alone.
- In this design the care membership is a row of its own without the administrator flag. Core also allows the flag on
  a `member_care` row, so such a row is split into two first. Losing administrator rights changes the other row, so
  the person keeps their care access and nothing else.

**Seed data.** `supabase/seed.sql` and the migration `demo_member_care_assignment` both create `member_care`
memberships that need approvals.

### Ref 5.5 Approving a carer

_Plan:_ §3.5(1), `AL-2899`.

_`approve_care_access_grant`_ works in one transaction:

1. Check fresh proof with `private.require_fresh_staff_proof`.
2. Take `private.lock_tenant` before any other lock.
3. Count the administrators as people. `public.account_links` ties a login to a Party, one Party for each login in a
   tenant.
4. With two or more, refuse if the approver is the administrator who proposed this carer, or is the carer. With one,
   allow it, write the audit entry and queue the notice to the outside reviewer.
5. Write the approval with the current _`restore_epoch`_, or with none until the operator has finished confirming
   carers after a restore, so that it admits nobody yet (Ref 7.13). Return how many people now hold care access.

**Races**

- _Two approvals at once._ The second waits at step 2 and then sees the first. Taking `private.share_lock_tenant`
  first and `private.lock_tenant` later deadlocks, because each waits for the other's shared lock (PostgreSQL
  locking).
- _A second administrator is added during a sole approval._ `change_membership_role` takes the same tenant lock, so
  the count is right for whichever comes first.

**Failure cases**

- _A login with no Party._ Two unlinked logins of one person would look like two people. Where the decision depends on
  telling them apart, this design refuses and asks for the link first.

**Invitations.** The approval names the invitation. An `AFTER UPDATE` trigger settles it:

```sql
CREATE TRIGGER care_settle_invitation
  AFTER UPDATE ON public.membership_invitations
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION private.care_settle_invitation();
```

- _Accepted._ `tenant_guard.accept_membership_invitation` writes the membership first and the status second. When the
  trigger runs, the membership exists, and the approval moves onto it with its current generation.
- _Revoked by any route._ The condition compares the stored values, so it also sees a status that a `BEFORE` trigger
  changed. A trigger on `UPDATE OF status` does not (PostgreSQL triggers).
- _Expired._ Time changes no row, so no trigger runs. An approval that waits for an invitation counts only while that
  invitation is `issued` and `expires_at` lies ahead.

### Ref 5.6 Emergency access

_Plan:_ §3.5(1), `BD-08`.

1. The carer names one person, gives a reason and proves who they are.
2. Core checks the approval, the eligibility for emergencies, that a person is asking and that no restore is running.
   The answer depends on the caller and the tenant, not on whether a case exists.
3. In one transaction Core writes the access row, the alerts and the event for the outside journal (§3.5(3)). The
   expiry is at most four hours after the start (§3.5(1)).
4. The reply says that the request was recorded. It gives no counts.
5. Every later read and download checks the row against `clock_timestamp()`, which moves on during a transaction while
   `now()` does not (PostgreSQL date and time).

- **Alerts stay in care's own queue.** Three notices at one moment in an ordinary mail log would show an administrator
  that three people are on a case.
- **More time** takes a new request with new proof and a new reason.
- **The record** has no update or delete right for any role that the app uses. A later review is a row of its own.
- **Older private notes** stay with their author here too, since the plan names no other reader for them (§3.5(1)).

### Ref 5.7 One answer for missing and not allowed

_Plan:_ §3.5(1), `VAL-00A-S1`, `BA-06`.

- **Order.** Check the caller's approval first. That refusal is the same for every id. Then look for the row and the
  right to it in one query. No row means one fixed error.
- **One error.** Every command and reader that takes a care id returns the same code and the same text.
- **Lists.** A list holds what the caller may read and no hint that something is hidden. Page by the last key seen,
  and send no total. A total such as `total_count` in `member_care_directory_rows` is safe only when it counts exactly
  the rows this caller may see.
- **Collisions.** A unique constraint can reveal a row by failing. Make a request key unique for each caller, and use
  random ids.

### Ref 5.8 Moving today's records

_Plan:_ §3.5(1), Stage `1A-α`.

The four tables can move as they are. `ALTER TABLE … SET SCHEMA private` takes the rows, indexes and constraints along
(PostgreSQL ALTER TABLE). One transaction does all of this:

1. Lock the four tables and `public.missionaries` in one fixed order, with a short `lock_timeout`. If a lock is not
   free, stop and try again.
2. Move the tables. Replace the foreign keys to missionaries and authors as Ref 5.2 describes.
3. Fill _`member_care_health`_ from the four columns, compare the rows, and drop the columns.
4. Replace the bodies of the six commands and of every reader and trigger. Keep the names and arguments of the
   `public` functions, which the old app version still calls.
5. Take away the direct rights on the tables.

**What happens to a write**

- _It holds its lock before the migration._ It commits, and its row moves along.
- _It is waiting when the migration commits._ It fails with an error that the table does not exist, and the carer sees
  that.
- _It comes later, from the old app version._ The new body checks the approval, then writes to the moved table or
  refuses.

The old version's direct table reads fail until the new one is live, so care pages show an error meanwhile.

**Care images.** Their rows on `public.media_assets` and `public.media_uses` are care data too and belong in the same
move. Today they show inside the page, and the plan allows downloads only (§3.5(1)).

**Find every reader from the database.** Search the catalog's function bodies, views, policies and triggers for the
table and column names, then the code, including `docs/security/field-policies/manifest.json`.

### Ref 5.9 A care file from upload to download

_Plan:_ §3.5(1), Care-File Activation, `B-2`, `BD-12`, `BD-26`.

**A storage policy does not stop the server key.** In Supabase a secret key acts as `service_role`, which has
`BYPASSRLS` (Supabase API keys). A care bucket in the same project is therefore open to whoever holds the web server's
key, and that key may see no care record (§3.5). One way out is a separate store or project for care files, with its
reading key held apart from the general one.

- _Ask._ Core checks the right to the case, the tenant's policy and that the second copy covers the store. It records
  the hash that the browser computed, a random object name and the admission facts of `BD-12`, which also go beside
  the file (Ref 6.5). Otherwise nothing is written.
- _Send._ The browser adds the object under that name.
- _Read back._ A server identity that can only read computes the hash. Different bytes are refused, even at the same
  length.
- _Register._ The file joins the case in the same transaction that checks the right once more. Until then nobody sees
  it.

**Details**

- **Adding only.** With an `INSERT` policy and no other, Supabase Storage refuses an upload that could overwrite a
  file (Supabase standard uploads). So the uploader cannot exchange what was read back.
- **An unclear end.** The answer to the upload was lost. The same request reads the object back. If it is there and
  matches, Core registers it. If it is missing, the carer sends it again. If it differs, it is refused and kept for a
  person to look at.
- **Object names** hold no case, person or original file name.
- **Download.** A form posts the file's id, so the browser's history and its list of downloads hold no address that
  names the file. Core checks the right, records the read and sends the bytes with `Content-Disposition: attachment`
  (RFC 6266) and `X-Content-Type-Options: nosniff` (MDN nosniff). It hands out no signed address, because such a link
  works until it expires, whoever uses it (Supabase storage access).

### Ref 5.10 Care pages that leak nothing

_Plan:_ §3.5(2), `[M-SHELL]`, `VAL-00E-S1A`, `FD-HOST-03`.

**One rule for the address.** _`isCareSurfaceOrApiPath`_ first applies `appPathname`, which removes the `/admin`
mount, and then `stripTenantAddress`. It answers yes for `/care`, `/api/admin/member-care` and everything below them.
It fits in `packages/auth`, which `@asym/lib` and the apps can import.

**A document of its own**

- Add `/care` to `POLICY_PAGE_PATHS.admin`, and an empty entry to `PAGE_HOSTS` in `scripts/security/headers.mjs`,
  which throws when a listed page has none. `TenantLink` then turns prefetching off for a link into or out of care and
  loads a new document. Links inside care do the same in this design.
- Core's boundary notices a crossing in an effect, so the page can render once before the reload. Testing the address
  while `TenantDocument` renders closes that gap.
- Put the care pages in a route group _`(care)`_ with its own layout, and keep the addresses. Today the root layout
  mounts `QueryProvider`, `PayloadClipboardGuard`, `UnresolvedGrantsGuard` and `AdminTanStackDevtools` for every page.
  Mount them from the other groups' layouts instead, and no other page moves.

**Data, in this design**

- The server sends an empty care page. The browser then asks for records with `POST`, and each request checks the
  right. `apps/admin/proxy.ts` refuses prefetch and `RSC` requests for care addresses.
- Records and ids stay in memory and are cleared when the page is left. The address holds no id. Today
  `/care/directory/[id]` puts a person's id into the browser's history. A reload then returns to the list.
- Reuse the headers in `protectedActionHeaders` of `apps/admin/next.config.ts`.
- `claimDocumentReload` stores the full address in session storage when a document is crossed. Store the hash from
  `opaqueReloadAddressKey` in both cases.

**Telemetry, in this design**

- _A care page._ `Sentry.init` does not run there.
- _The click into care._ `onRouterTransitionStart` returns before `captureRouterTransitionStart` when the target is
  care.
- _Breadcrumbs, errors and traces of other pages._ `beforeBreadcrumb`, `beforeSend` and `beforeSendTransaction` apply
  the rule to every address they carry.
- _The server._ The same hooks in the server and edge settings, and a check before `captureRequestError`.
- _`global-error.tsx`._ On a care address it neither reports nor writes to the console.

The hosting provider keeps a request log of its own. Look at what it stores for these pages. Ids travel in the body in
this design, so the log cannot hold one.

### Ref 5.11 Crisis records and stewardship

_Plan:_ Stage `1A-γ`, `BD-12`, `BD-26`, `PQ-09`.

- **Contact tree.** Each line has a person, a channel, an order, who calls and when the line was last checked. It
  prints as a call list. Printing counts as a read.
- **A round of calls.** Each line ends as reached, not reached or unknown, with the caller and the time. For calls
  made from paper, store the time of the call and of the entry.
- **Proof of life** is a statement with its source, its time and the person who recorded it. A correction is a new
  one, and the first stays.
- **Handoff.** The sender sees the exact text that the receiving team will get, and it is built from a short list of
  permitted fields. A missing security level or publishing mark counts as the strictest one.
- **Retention.** Keep the start event as a date with its precision, so that "14 March 2026" does not become midnight
  somewhere. "Not yet happened" and "unknown" are two values.
- **Holds** are rows with a person, a reason, a start and an end.
- **Disposal.** Lock the record, then look for the schedule, the event and any hold that has not ended. A hold placed
  at the same moment either comes first and stops the disposal, or finds the record gone and says so. A file attached
  to the record stays (Stage `1A-γ`).
- **Privacy requests.** A person marks each part to leave out and why. That list is care data too.

### Ref 5.12 Options that were weighed

_Plan:_ §3.5(1), §3.5(2).

- _Store "approved" on the membership._ Every command that touches a membership would have to remember to clear it.
- _End approvals with a nightly job._ A removed carer keeps access until it runs.
- _Copy the tables and keep both in step._ Two writers, a catch-up step and a copy left in `public`.
- _Two root layouts in Admin._ Next.js then loads a new document by itself (Next.js route groups), but every other
  page would have to move.

## Ref 6. The seal, care mail and Support

This chapter works out one design for the sealed handoff, the mail around it, the airlock and replies to Support.
Nobody has run it. Care records are in Ref 5, the journal and restores in Ref 7, grants in Ref 4.

### Ref 6.1 Support and mail in Core today

_Plan:_ §3.5(3), `[M-SEAL]`.

- **Two kinds of database access.** Row security binds `authenticated` and also `tenant_guard`, the role that owns the
  Support commands. It does not bind `service_role` or `postgres`.
- **Staff write some tables directly:** status, priority, snooze, assignee and team on `support_conversations`, new
  rows in `support_assignments`, and rows of `support_conversation_labels`.
- **Commands lock the conversation first,** for example `support_send_reply`. The router
  `inbound_email_route_to_support_hub` finds one without locking it.
- **The router matches** any `In-Reply-To` or `References` value against `email_headers->>'messageId'`, whatever the
  status. Failing that, it matches the sender's address and the subject, without one leading `Re:`, `Fw:` or `Fwd:`,
  among conversations that are not resolved.
- **No Support reply leaves Core.** `support_send_reply` stores a message as `queued` or `draft` and calls no
  provider.
- **Attachments are thinly recorded.** `support_message_attachments` has a nullable `url` and no provider id.
  `email_inbound_messages` has `attachment_count`, and its `payload` holds the webhook data, which can name files.

### Ref 6.2 The parts and what each may do

_Plan:_ §3.5(3), `[M-SEAL]`, `[M-WORM]`, `BD-27`.

The work is split so that no stolen credential of a background part can start a seal or give it the wrong ending.

| Part                     | Can                                                                                   | Cannot                                                                         |
| ------------------------ | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Web server               | Run the person's commands. Pass a finished record to the journal worker               | Make a record's keyed hash, write the journal, remove or return a conversation |
| Journal worker (Ref 7.5) | Write records, and acknowledge each with the stored bytes                             | Make a record, remove or return                                                |
| File copier              | Add a care file. A second identity, which can only read, checks it (Ref 5.9)          | Read, list, overwrite or delete a file, remove or return                       |
| Finisher                 | Read the journal. Ask for the removal or the return, with the stored records as proof | Make a record, write the journal, acknowledge                                  |

The background parts sign in to the database with the right to run a few commands and no right on any table.

**What the design keeps**

- _`pending_seal_intents`_: conversation, who asked, the request id, the chosen carers, the time, the expected files,
  and each attempt with its seal id, place and acknowledgement.
- _`seal_ledger`_: how each seal ended. A repeated request reads its answer here.
- _`seal_fence_id`_: a nullable column on each table that ordinary readers can reach. It is filled while the
  conversation is hidden. Below it is called the mark.
- _`content_revision`_: a counter on the conversation. A new, edited or deleted message, attachment or private note
  raises it, and so does a new subject. Status, assignment and labels do not. The airlock uses it too (Ref 6.13).

### Ref 6.3 From the request to "Sealed"

_Plan:_ §3.5(3), `[M-SEAL]`, `[M-NOTICE]`, `BD-10`, `BD-26`.

A conversation is _hidden_, then its seal is _recorded_, then it is _sealed_. The only other way is from _hidden_ to
_returned_.

1. **Hide.** One transaction, run by the person's own request. It locks the conversation `FOR UPDATE` and compares
   _`content_revision`_ with the number that the person's page was built from. If they differ, it changes nothing and
   the page shows what is new. It refuses a conversation with a known file when there is no care-file policy, or when
   the second copy does not cover the care file store (§3.5(1)). Otherwise it marks every row, holds back queued
   replies, and writes the reply list (Ref 6.9) and the pending row. Last, it takes a place in the journal and builds
   the _`seal_intent`_ record with its keyed hash (Ref 7.1). The record holds ids and the counter, and no id of a
   person. Among the ids are the provider's ids of the conversation's mail, and a keyed hash of each message id.
2. **Record.** The same request passes the record to the journal worker, which writes it and acknowledges it. The
   database keeps the place and a hash of the record, and never the record itself, so the worker cannot send an intent
   without a live request.
3. **Make the files safe** (Ref 6.5).
4. **Remove.** One transaction moves the conversation into care and out of Support (Ref 6.6). Only then does the
   person see "Sealed".

**If the person vanishes.** The worker writes an organization's records in order (Ref 7.5), so an open place would
hold up the records behind it. An attempt therefore lapses quickly, for example after 30 seconds. A timed command
builds a _`seal_aborted`_ record for the same place, and that record goes out like any other. The conversation stays
hidden through the grace period. A repeat finds the pending row by its request id. If the attempt is open, it builds
the same record again, checks it against that hash and sends it, and starts a new attempt with a new seal id and place
if the last one was aborted. The return is possible when the grace period is over and every attempt is recorded as
aborted. While the journal refuses writes, that cannot happen, and the conversation stays hidden.

**Why the intent does not wait in a table.** A background job would then send it after the web server had died, and
the conversation would be sealed. The plan returns it in that case (§3.5(3)).

### Ref 6.4 Settling the journal: one ending only

_Plan:_ §3.5(3), `[M-SEAL]`, `[M-WORM]`, `BD-27`.

The intent and the aborted record of one attempt share **one object key**, made from the organization and the place.
The first valid one stored there decides, and either one fills the place, so no gap appears. They have the same event
id and differ in kind. The worker can thus tell them from a second live database, which Ref 7.3 stops.

- S3 stores an object sent with `If-None-Match: *` only if the key is free (S3 conditional writes). After any answer,
  or none, the worker reads the key and acknowledges what is there.
- **A missing object proves nothing.** A write whose answer was lost can still arrive. The worker therefore never
  takes "not found" as "aborted". It tries to create the aborted record and then reads the key.
- The acknowledgement and the two final commands take the stored bytes and check the keyed hash inside the database. A
  forged record passes none of them, and Ref 7.3 describes how the worker goes on after one.
- The removal needs the worker's acknowledgement _and_ the finisher's own copy of a valid intent. The return needs
  both for the aborted record of every attempt, and the end of the grace period on the database clock. If the two
  disagree, the conversation stays hidden and an operator is alerted.

### Ref 6.5 Files: find, copy, read back

_Plan:_ §3.5(1), §3.5(3), `BD-10`, `BD-12`, `BD-26`, _File discovery_ in the tests.

**Known before the hiding step.** A file is known when `support_message_attachments` has a row with a `url`, when
`attachment_count` is above zero, or when the stored `payload` names one. An old entry with neither a link nor a
provider id does not count.

**After the intent is recorded,** the copier asks the provider for the list of every inbound message that has a
`resend_email_id`, also when Core recorded zero. It compares that list with what Core knows.

| What it finds                                                                                                           | What happens                                                                       |
| ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| The full list is empty, and Core knew of no file                                                                        | The message continues as text only                                                 |
| Files with working links, and a policy in force                                                                         | Each is copied, read back and compared by length and SHA-256                       |
| A file that Core did not know, and no policy                                                                            | Nothing is copied. The conversation stays hidden. A new policy wakes the same seal |
| The list fails or is cut short, a listed file has no link, or a file of an inbound message that Core knew is not listed | The conversation stays hidden and the copier tries again                           |
| An old entry with neither link nor provider id                                                                          | Recorded as absent at the source                                                   |

- The copier reads the provider's answer before `listReceivedEmailAttachments` filters out entries without
  `download_url`. The list has pages of 20 entries by default and at most 100, and is complete only when the last page
  has `has_more` false (Resend list attachments).
- A download link works for one hour (Resend attachments). After a pause the copier asks for the list again and
  matches files by their provider id.
- Each copy has one random name, chosen before the first try, and is created once. A repeat finds it and compares the
  bytes.
- Beside each copy goes a small object with the seal id, the hash and the facts of `BD-12`, under a keyed hash. The
  second copy covers it too, so a lost database does not lose these facts.

### Ref 6.6 The removal, and a crash at every step

_Plan:_ §3.5(3), `[M-SEAL]`, `[M-NOTICE]`, `[M-AIRLOCK]`.

**The transaction, in order**

1. Lock the pending row. If the seal has ended, return that answer.
2. Check the intent (Ref 6.4), that every expected file is admitted or recorded as absent, and that no email still in
   flight has to be waited for (Ref 6.10).
3. Check that each chosen carer is still approved. If they are not, the content still enters care, but it waits for
   care review with no reader.
4. Lock the conversation. Write the care intake, messages and file links.
5. Move the audit entries to _`sealed_care_audit_archive`_, and the facts needed for late bounces to
   _`sealed_outbound_deliveries`_.
6. Delete the rows of Ref 6.7, children before parents.
7. Set the reply list from _pending_ to _sealed_. In a later statement, release the mail that waited, so that it is
   sorted once (Ref 6.9).
8. Write _`seal_ledger`_, the _`seal_committed`_ record for the journal, the notice to the person who started it, and
   the drop message for each outside client that is on record (Ref 6.13).

**Where a process can die**

| It dies                                          | What is true then                       | What happens                                                                                              |
| ------------------------------------------------ | --------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| After _hide_, before the call to the worker      | Hidden, place open                      | The attempt lapses. A repeat starts another. Without one, the conversation returns after the grace period |
| While the intent is on its way                   | Hidden, outcome unknown                 | The worker reads the key. If it is empty, a repeat or the aborted record settles it                       |
| After the object, before the acknowledgement     | Recorded, and Core does not know it yet | The worker reads every open place again and acknowledges what it finds                                    |
| During the copies or the removal                 | Recorded, nothing removed               | The copier goes on and makes no copy twice. The removal rolls back and runs again                         |
| After the removal, before the answer             | Sealed                                  | A repeat gets the answer from _`seal_ledger`_                                                             |
| After the last aborted record, before the return | Hidden                                  | The finisher runs the return when the grace period is over                                                |

The return, also one transaction, clears the marks and the seal's reply keys, releases waiting mail and queued
replies, and writes the ledger and the notice.

### Ref 6.7 Finding the places to clean

_Plan:_ §3.5(3), "What a seal must clean".

**Two queries.** The first lists tables that may hold or point at Support content. On Core it gives 37 rows, and some
concern other subjects.

```sql
WITH RECURSIVE reach(rel) AS (
  SELECT unnest(ARRAY['public.support_conversations',
                      'public.email_inbound_messages']::regclass[])::oid
  UNION
  SELECT c.conrelid FROM pg_constraint c
  JOIN reach r ON c.confrelid = r.rel WHERE c.contype = 'f')
SELECT rel::regclass AS place, 'foreign key' AS found_by FROM reach
UNION
SELECT a.attrelid::regclass, 'column ' || a.attname
FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r','p','m') AND a.attnum > 0 AND NOT a.attisdropped
  AND n.nspname NOT IN ('pg_catalog','information_schema')
  AND (a.attname ~ '(conversation|support_message|inbound_email)'
    OR a.attname IN ('subject_id','record_id','resource_id','source_id',
      'linked_record_id','target_id','message_id','resend_message_id'));
```

The second finds functions that row security does not bind: rows of `pg_proc` with `prosecdef`, an owner with
`rolbypassrls` or `rolsuper`, and a `prosrc` that names a Support table, `email_inbound_messages`, `email_events` or
`mail_event_holds`. Today it gives `mail_inbound_store`, `mail_delivery_apply_event`, `mail_delivery_sweep`,
`admin_workflow_run_summaries` and `private.record_receipt_non_delivery`.

A CI test can run both after the migrations and fail on every line for which a file in the repository holds no
decision.

**The places at `8875c1d981`**

| Place                                                                                                   | Link                                                                                                              | What this design does                                                                                                   |
| ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `support_messages`, `support_message_attachments`, `support_conversation_labels`, `support_assignments` | Foreign keys that cascade                                                                                         | Carried into care where needed, then deleted                                                                            |
| `support_audit_log`                                                                                     | A foreign key that cascades. Some entries have no conversation and name the mail in `metadata->>'inboundEmailId'` | Archived first                                                                                                          |
| `email_inbound_messages`                                                                                | `support_messages.inbound_email_id`, and `conversation_id` and `support_message_id` as plain text                 | Deleted. The provider's id stays in the private list, so that a replay or a recovery run does not import the mail again |
| `support_inbound_routing_reviews`                                                                       | A foreign key that cascades from the mail                                                                         | Deleted with it                                                                                                         |
| `workflow_dispatch_requests`, `workflow_work_claims`                                                    | `subject_type` and `subject_id`, and ids in `context`                                                             | Deleted. `email_inbound_messages.initial_dispatch_request_id` points at the first                                       |
| `support_bulk_move_operations`                                                                          | `conversationId` inside the JSON array `items`                                                                    | The item is taken out of the array, and `status` is worked out again. A row left without items is archived and deleted  |
| `email_send_logs`, `email_events`                                                                       | `support_messages.outbound_send_log_id` and `resend_message_id`                                                   | Replaced by the private delivery record                                                                                 |
| `private.mail_event_holds`                                                                              | `message_id`                                                                                                      | Matching rows are applied to the private delivery record, then deleted                                                  |
| `audit_logs`                                                                                            | `resource_type`, `resource_id`, `details`                                                                         | Archived, then deleted. No Support command writes here today                                                            |
| `mission_control_task_links`, `mission_control_attention_items`, `crm_notes`                            | `record_type` and `record_id`, `task_id`, `linked_record_type` and `linked_record_id`                             | No Support writer today. A check fails when a row names a Support conversation or its mail                              |
| `support_tickets`, `support_contacts`                                                                   | None                                                                                                              | Left out. A check fails when either gains a link                                                                        |

The `reason` of a bulk move is typed by staff and copied to the audit entries of every conversation in the batch. It
can describe the sealed one, and changing it can show that something was sealed. Whoever fills the short list of
§3.5(3) has to weigh both.

### Ref 6.8 Hidden means missing

_Plan:_ §3.5(3), "Hidden means missing", `VAL-11-1Ab`.

**One rule in the database covers most paths.** Each marked table gets a restrictive policy, which applies on top of
every other policy (PostgreSQL CREATE POLICY).

```sql
CREATE POLICY sealed_is_missing ON public.support_messages
  AS RESTRICTIVE TO authenticated, tenant_guard
  USING (seal_fence_id IS NULL);
```

Every list, count, search and export on a signed-in session then sees the row as missing, and so does every command
that `tenant_guard` owns. A writer that waits for the seal's lock checks the row again when the lock is released,
finds the mark, and changes nothing (PostgreSQL isolation). The seal's own commands belong to a role that the policy
does not name.

**What the policy does not cover**

- **New child rows.** A foreign-key check ignores row security (PostgreSQL row security), so a label or an assignment
  could still be added to a hidden conversation. A `BEFORE INSERT` trigger on the child tables looks for the parent
  with `seal_fence_id IS NULL ... FOR KEY SHARE`. It raises `23503`, the error for a missing parent. That lock
  conflicts with the seal's `FOR UPDATE` and not with ordinary updates (PostgreSQL locking).
- **Messages, attachments and notes.** Here the trigger raises the counter on the parent instead, with the same
  condition. No row updated means no parent.
- **Changes to existing child rows.** PostgreSQL locks the child before the trigger runs, so a trigger that then locks
  the parent can deadlock with a seal. Deleting a label needs no trigger, because the policy is enough. Editing or
  deleting a message goes through a command that locks the conversation first, and no role gets the direct right.
- **`service_role` readers.** Files to start with are `inbound-delivery.ts`, `inbound-email.ts`, `inbound-routing.ts`,
  `ledger.ts` and `summaries.ts`, and `support-hub/audit.ts` and `support-hub/move-service.ts`, which write. There may
  be more. Move each to a command, then revoke the table right from `service_role`.
- **`postgres` functions.** Each gets the condition in its own query.
- **`support_bulk_move_operations` and `support_inbound_routing_reviews`.** Staff sessions read them directly. A
  server function that leaves out hidden items replaces that right.
- **`audit_logs`.** A trigger with `WHEN (NEW.resource_type LIKE 'support%')` skips an entry whose conversation is
  missing. Other writers pay only for the comparison.

**Two seals at once.** A row shared by several conversations, such as a bulk move, is filtered by item and not marked.
An item shows again only when its own seal is returned.

**Retiring a team or an SLA policy** (`BD-10`). _`retired_at`_ replaces the delete, and staff lose the direct `DELETE`
right. A table constraint keeps a retired policy from being the default. Choosing a default and retiring a policy are
two commands that first lock all of the tenant's policies in id order. Each does its work in one transaction and
clears the old default only after it has found the new one alive. A single `UPDATE ... SET is_default = (id = $1)` can
fail, because the unique index is checked row by row. An old settings page can still send a retired id, and staff set
`team_id` directly today. So the check against new use of a retired team or policy belongs in the database, on
`support_conversations`, `support_assignments` and `support_inbox_settings`.

### Ref 6.9 Mail that arrives

_Plan:_ §3.5(3), "Mail that arrives", `REQ26-D01-R03`, `REQ26-D01-R04`, `B-3`.

**Staging.** Every inbound message goes first to _`mail_inbound_staging`_, a private table that only the sorting job
reaches. The webhook brings the provider's email id, `message_id`, sender, recipients, subject and attachment names
(Resend email.received). `In-Reply-To` and `References` come only with the body, from a second call, so mail cannot be
sorted on arrival. An empty body with attachments counts as fetched.

A staged message is _new_, _ready_ (fetched), _waiting_ (a seal or a restore is under way), _in Support_, _in care_ or
_for a carer_. Only the step to _in Support_ creates the rows in `email_inbound_messages`, `support_messages` and,
where a person has to choose an inbox, `support_inbound_routing_reviews` and `workflow_dispatch_requests`.

**The private reply list.** _`care_reply_keys`_ is written in the hiding step. It holds for each seal the message ids
of the conversation, the sender and subject, and the provider ids of its mail. One SQL function, called by the router
and the seal, makes the sender and subject strings. Only the sorting function can read the list. It takes the id of a
staged message and returns nothing, so its caller cannot ask about a sender.

**The order of sorting.** Mail for an organization that is being restored stays _waiting_. For other mail, one
transaction at the default isolation level takes these steps, one statement each:

1. Is a recipient a reserved care address? Then the message goes to that case, whatever thread it quotes. With two
   cases it goes to a carer.
2. Read the reply list and lock the rows that match `FOR SHARE`. A pending seal means _waiting_. A finished one is
   explained below.
3. Find a visible conversation with the router's rules, and lock it. If it was marked meanwhile, start again.
4. **Read the reply list again,** in the same way.
5. Put the message into that conversation, or into a new one.

Without the second reading, a seal that commits between steps 2 and 3 makes the router find nothing, and the reply
opens a _new_ conversation in Support. Without the first, a reply can miss a conversation that returns at that moment
and start a second one.

The end of a seal changes the list first and releases waiting mail in a later statement. It has to wait for the
sorter's lock, so it finds every message that the sorter left _waiting_.

**Mail in a routing review** has not been routed yet. The hiding step moves each such message that the reply list
matches back to staging as _waiting_, with its review and its dispatch request. When a person chooses an inbox, the
message takes the same five steps.

| The seal commits                  | Result                                                                             |
| --------------------------------- | ---------------------------------------------------------------------------------- |
| Before step 2, or between 2 and 3 | The list matches and the mail waits                                                |
| Between finding and locking       | The lock finds a mark. The sorter starts again and the mail waits                  |
| After the lock                    | The seal waits, sees a higher counter and refuses. The person sees the new message |

**After a finished seal**

- A reference to a message of exactly one case, from an address that took part in it, joins that case.
- The same reference from another address, a match by sender and subject only, or matches with two cases go _for a
  carer_. The plan leaves open how long they wait and whether a resolved conversation holds such mail too (§3.5(3)).
  The simplest choice has no timer and treats resolved ones alike. A new message from that sender with a common
  subject, such as "Question", then waits too.

**Reserved care addresses.** An example is `care-<random>@` on the domain that receives the tenant's care mail. The
database refuses the pattern in `support_inbound_routes.match_value` and `support_inboxes.inbound_address`. The sorter
tests the pattern and not only the known addresses, so a `domain_default` route cannot catch one that a restored
database has forgotten. That message is stored unread.

**Duplicates.** Only the provider's email id is compared. `inbound-recovery.ts` looks back seven days and can bring a
message again after its row was deleted, so it goes through the same staging function.

**Changing over.** Old servers keep calling `mail_inbound_store` during a release. If the migration replaces its body
so that it writes to staging and answers `held`, they take their existing path: status 200 and no dispatch. The same
migration moves received mail that was not yet routed into staging, and takes the right to run the old routing
functions from `service_role`.

### Ref 6.10 Mail that goes out

_Plan:_ §3.5(3), "Mail that goes out", §3.7(1), _Care mail_ in the tests.

**A carer's reply** is stored in _`care_outbound_messages`_ with its text, recipient and request id. It needs its own
store, because `gateway-core.ts` writes `email_send_logs`, and `auditSuppressed` writes the ordinary audit log when
consent refuses a send.

| State                                       | A repeat of the same request                                        |
| ------------------------------------------- | ------------------------------------------------------------------- |
| _Waiting_                                   | Checks consent now. If it is refused, one refusal is stored in care |
| _Being sent_, lease still running           | Changes nothing                                                     |
| _Sent_ or _failed_                          | Returns the stored result. No call to the provider                  |
| _Unknown_: the lease ran out with no answer | Says that the result is not yet known. Reconciliation decides       |

- The claim commits before the call to the provider. The call carries an idempotency key, which Resend keeps for 24
  hours. The same key with different content gives an error (Resend idempotency keys). This design keeps the exact
  request and does not repeat the call by itself.
- A message in _unknown_ is settled by a webhook event that carries its random tag. The tag, the sender name and the
  reserved reply address name no case.
- `Reply-To` is the case's reserved address. The `message_id` that the provider really used is added to the reply
  list, so a mail client that ignores `Reply-To` still leads to care.

**Email in flight when a seal begins.** Every sender of Support mail claims a message in a transaction that locks the
visible conversation. After the hiding step no claim succeeds. An earlier claim may finish. The removal waits for its
result, for at most the plan's ten minutes (§3.5(3)), and then stores it as _unknown_ in
_`sealed_outbound_deliveries`_.

### Ref 6.11 Answers to the mail provider

_Plan:_ §3.5(3), "Mail that goes out", `VAL-00C`.

Today `processResendWebhook` gives different answers for stored, held and duplicate events, and a `503` with
`mail_record_not_found` for a marked message that it cannot find.

**One way to remove these differences is to look nothing up while answering.** The handler checks the signature,
stores the event once under its provider event id in a private table, and answers `200` with a fixed body. It answers
with an error only when it could not store the event. A worker applies the event afterwards.

- The worker looks in `email_send_logs`, then in _`sealed_outbound_deliveries`_, then in _`care_outbound_messages`_. A
  bounce or complaint counts wherever it is found. Ref 6.14 covers groups. The private record holds the provider's
  message id, the tag, the recipients and the result, and no subject or text.
- If nothing matches, the event stays and is tried again, because a callback can overtake the sender's own commit.
- When an event is settled, everything except its id is cleared. `mail_delivery_sweep` keeps held events for 90 days
  today. The plan's target for a settled id is 30 days (§3.5(3)).
- Resend's automatic attempts end after about 28 hours, and a person can replay an event by hand at any time (Resend
  webhook retries).

### Ref 6.12 What a seal costs while it starts

_Plan:_ §3.5(3), `VAL-11-1Ab`, §8.

The obvious design locks the whole tenant while a seal starts. All of its inbound mail then waits, and so does
everything else that takes the lock in `private.share_lock_tenant`. This design needs no such lock, because the sorter
reads the list again (Ref 6.9).

| What waits                                                  | For how long here                                                                   | How to keep it small                                                                                                                                                       |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mail and staff work on the same conversation                | The hiding transaction                                                              | Prepare the file list before it                                                                                                                                            |
| Other events of the tenant that need a place in the journal | From taking the place to the commit                                                 | Take the place last                                                                                                                                                        |
| Journal records behind an interrupted attempt               | Until it lapses, 30 seconds in the example. The events themselves have taken effect | Let attempts lapse early. A repeat gets a new place                                                                                                                        |
| Mail that matches the hidden conversation                   | Until the seal ends, longer during an outage of the provider or the journal         | Nothing else of the tenant waits. Alert on the age of the oldest pending seal, with no name                                                                                |
| Body fetches of all tenants                                 | While a seal lists many files                                                       | `inbound-email-processing.ts` has one throttle of 8 a second for everybody. Give seals a small share of it                                                                 |
| The removal                                                 | While it searches `audit_logs`, which has only its primary key                      | A partial index on tenant, type and id for Support types. `CREATE INDEX CONCURRENTLY` lets writes continue and cannot run in a transaction block (PostgreSQL CREATE INDEX) |
| Every Support read                                          | The check of one column in the row                                                  | Keep the mark on the row itself                                                                                                                                            |
| Everybody, once, at rollout                                 | `ALTER TABLE` takes an `ACCESS EXCLUSIVE` lock (PostgreSQL ALTER TABLE)             | Add nullable columns without a default, one table at a time, with a short `lock_timeout`                                                                                   |

### Ref 6.13 The airlock

_Plan:_ §3.5(4), `[M-AIRLOCK]`, `FD-TRIAGE-01`.

A clearance is a row in _`support_clearances`_: the conversation, the value of _`content_revision`_ that the person
saw, who cleared it and when, and who ended it and when. It counts only while nobody has ended it and its number
equals the conversation's counter. New content therefore ends it with no extra write, and a label changes nothing. A
fingerprint of the content is weaker: a note that is added and deleted would bring an ended clearance back.

**A read** is one transaction:

1. Lock the visible conversation `FOR SHARE`.
2. Compare the clearance with the counter. Refuse as if the conversation did not exist.
3. Read all messages and attachments. Leave out label names and descriptions.
4. Write _`external_projection_disclosures`_: client, grant, conversation, counter and time.
5. Commit, and only then send.

- `FOR SHARE` lets several clients read together and makes a new note or a seal wait.
- Lists and searches for outside clients start from valid clearances, so an uncleared conversation is in no count.
- An attachment download makes the same check and its own record. So does a list or a search, for each conversation of
  which it returns anything.
- The seal's removal reads this table. Each client on it gets one message with the handle that it used, saying that
  the content is withdrawn. The rows then move into care, with a note that Core cannot take back what was copied.

### Ref 6.14 Replies to Support

_Plan:_ §3.7(2), `VAL-11b`, `TS-07`.

**One recipient.** _`support_reply_intents`_ holds the reviewed text, its recipients and the request id.
_`support_reply_intent_recipients`_ holds for each person the address, the consent decision and the result.
`email_send_logs` cannot take a Support reply yet. `email_send_logs_gateway_record_check` and
`email_send_logs_purpose_check` list the known purposes and sources and demand a `recipient_id`, so a sender whom Core
does not know needs a kind of its own.

**Threading.** The header rules come from RFC 5322, section 3.6.4.

- `In-Reply-To` holds the `Message-ID` of the message being answered. `References` holds that message's `References`,
  followed by its `Message-ID`.
- Custom headers are passed to Resend in `headers` (Resend send email). The page does not say whether it accepts a
  `Message-ID` of your own.
- The real one can be read with the sent email's id, and events carry it too (Resend retrieve email, Resend
  email.bounced). Store it in `email_headers`, where the router looks. Without it a reply matches only by sender and
  subject.

**A group.** One call with visible `to` and `cc` makes one message. Resend allows 50 addresses in `to` (Resend send
email).

- `recipient_count` holds the true number. `mail_delivery_apply_event` suppresses only when that number is 1, so a
  group needs another rule: compare the event's addresses with the stored recipients, and suppress when exactly one
  member is clearly named. Otherwise the event waits for a person (§3.7(2)).
- The bounce page shows the message's `to` list and a text, and no separate field for the failed address (Resend
  email.bounced). For a group, `to` may therefore be the whole group.
- Check every member's consent before the call. This design leaves out a suppressed member, records why, and shows it
  in the preview. If that changes between preview and sending, the reply stops and the person sees it.
- Resend keeps a suppression list of its own that covers the whole provider account (Resend suppressions).

**When the conversation is sealed,** these tables are places like any other (Ref 6.7). Their delivery facts move to
_`sealed_outbound_deliveries`_, one row for each member.

## Ref 7. The outside journal and restores

This chapter shows one way to build the outside journal, and what happens when a database comes back from a backup.
The seal is in Ref 6, care approvals are in Ref 5, grants in Ref 4 and the books in Ref 9 and Ref 11. No list in this
chapter is complete. What §3.5(3) protects stays protected, also where a list here does not name it.

### Ref 7.1 What one record holds

_Plan:_ §3.5(3), `[M-WORM]`, `ADR-0038`.

_Worked design._ The transaction that makes the change also builds the finished bytes of the record and stores them in
a private table, _`private.csr_journal_outbox`_. Every attempt sends those same bytes. A seal's intent is the
exception: its bytes are never stored in the database (Ref 6.3).

```json
{
  "v": 1,
  "org": "6f0c…",
  "place": 1042,
  "event": "b7d1…",
  "kind": "receipt_number_issued",
  "at": "2027-03-04T09:12:31Z",
  "ids": {
    "legal_entity": "11aa…",
    "number": 4712,
    "facts": "90be…",
    "gift": "3c55…"
  },
  "run": "c2aa…",
  "key": "k1",
  "mac": "…"
}
```

- `run` names the database that wrote the record. A restored database gets a new value (Ref 7.6).
- `mac` is a keyed hash over the other fields. Nothing forged in the journal may create or finish a seal (§6, Stage
  `1A-β`), and storage rights alone cannot prevent a forgery. The committing transaction makes the hash with a key
  that only one private function can use. The database stores it encrypted under a key kept outside, so no dump holds
  it in the clear (`TS-02`). The worker never sees the key. A copy in the key service lets the start check verify
  records after a loss.
- Each kind has a short list of fields, and the function that builds the record refuses any other. There is no field
  for text, a name, an address or a file name.

**Disposals need care.** `ADR-0038` keeps file names, paths, raw hashes and raw Party ids out of the proof, yet a
replay has to find the file in an older backup. One way is to give every document a random reference when it is
created, and to use it as the id of the disposal. Every backup of the document then holds it too. A random reference
on each Party works the same way for erasures.

### Ref 7.2 Place and order

_Plan:_ §3.5(3), `[M-WORM]`.

_Worked design._ Each organization has one row in _`private.tenant_journal_sequences`_ with its next place. The
transaction locks that row, takes the place and writes the outbox row.

```sql
UPDATE private.tenant_journal_sequences SET next_seq = next_seq + 1
 WHERE tenant_id = p_tenant RETURNING next_seq - 1 INTO v_place;
INSERT INTO private.csr_journal_outbox (tenant_id, seq, event_id, payload)
VALUES (p_tenant, v_place, p_event, v_bytes);
-- UNIQUE (tenant_id, seq) and UNIQUE (event_id)
```

- **Why not a PostgreSQL sequence.** A rollback does not undo `nextval`, so an ordinary failure would leave a hole
  that looks like a lost record.
- **What it costs.** Transactions of one organization that record an event wait for each other from here until commit,
  so take the place last.
- **The books apart.** A receipt may not wait for accounting (`BK-27`). So the records of the books have a row, an
  outbox and a key prefix of their own, and what this chapter says of an organization's order and last record holds
  for each of the two.
- **Who can call it.** Only the commands that make the change. `service_role` can neither run the function nor read
  the outbox. Otherwise a thief with the web server's key could see which conversations were sealed (§3.5).

### Ref 7.3 Writing once, and two writers for one key

_Plan:_ §3.5(3), `[M-WORM]`, `FD-WORM-01`, `BD-07`.

_Fact._ Object Lock protects one version of an object and not its name. A second `PUT` to the same key makes a second
version, and a plain `DELETE` puts a delete marker on top (_S3 Object Lock_). The conditional write closes that hole.
`PUT` with `If-None-Match: *` succeeds only when the key has no current object and otherwise answers `412`. After a
delete marker it succeeds again (_S3 conditional writes_).

_Worked design._ The key holds only the organization and the place, as in `tenant/<org>/000000001042.json`. With the
event id in it, two events for one place would not collide.

| Answer to the `PUT`                    | What the worker does                                                                                                                                                                                    |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Success                                | Acknowledges the outbox row                                                                                                                                                                             |
| Time-out, `5xx` or `409`               | Sends the same bytes to the same key again                                                                                                                                                              |
| `412`, same bytes stored               | Acknowledges. An earlier try had worked                                                                                                                                                                 |
| `412`, a valid record of another event | Stops this organization's writing and raises an alert. Two databases act as the live one (Ref 7.6)                                                                                                      |
| `412`, a forged record                 | A database function checks the stored bytes against the keyed hash and refuses them. The worker raises an alert and writes to the same place with the suffix `-r1`. Readers do not apply the forged one |

- On S3 a bucket policy can refuse every write without the header (_S3 enforced conditional writes_) and deny deletion
  to every role that Core uses.
- The reader uses the oldest version with a valid hash and reports a second version or a delete marker as tampering.

**How long a lock lasts.** Object Lock needs a period. A record has to outlast every backup that can still be restored
(§3.5(3)), so choose a generous one and extend it in time. Records of the books matter longer, because every restore
checks the books against them (§3.6(4.9)). Lock those for as long as the books are kept. Compliance mode lets a lock
be extended and never shortened (_S3 Object Lock_).

### Ref 7.4 What storage providers do

_Plan:_ §9.5, `BD-07`, `FD-WORM-01`, `TS-01`, `PQ-10`.

_Facts,_ read on 22 December 2026. The hosting owner picks the launch storage (§9.5). "S3-compatible" does not promise
these two features. Test them with 20 writers that race for one key in a locked, versioned bucket.

| Storage          | Lock that nobody can lift                                                                          | Create only if absent                                          |
| ---------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Amazon S3        | Yes, in Compliance mode, short of closing the account                                              | Yes                                                            |
| Cloudflare R2    | No S3 Object Lock and no versioning. Whoever configures the bucket can remove its own bucket locks | Yes, one winner                                                |
| Backblaze B2     | Yes, in Compliance mode, 1 to 3,000 days                                                           | Not documented for `PUT`. Others report a `501`                |
| Tigris           | Yes, with snapshots on                                                                             | Yes, by its own published test                                 |
| Wasabi           | Yes                                                                                                | Not verified                                                   |
| SeaweedFS        | Yes, chosen when the bucket is made                                                                | Ignored on locked buckets in 4.07. Atomic from 4.18            |
| Ceph RGW         | Yes                                                                                                | Depends on the release. In one test of 18.2.4 every writer won |
| Garage           | No                                                                                                 | No                                                             |
| Supabase Storage | No                                                                                                 | Not listed for `PUT`                                           |

The MinIO server is not maintained any more (_MinIO repository_). Storage that locks but cannot create conditionally
lets a late retry add a second version, which §3.5(3) rules out.

### Ref 7.5 The worker, delays and gaps

_Plan:_ §3.5(3), `[M-WORM]`, `TS-04`, §8.1.

_Worked design._ The database role _`worm_journal_worker`_ can sign in and has no right on any table. It may run two
functions: one hands it the next unacknowledged rows, the other acknowledges one. The role `cms_runtime` is a pattern
to copy. The worker's storage key writes and reads under the journal's prefix. It cannot delete, lift a lock or change
the bucket. The start check has another role and a key that only reads.

- The worker writes each organization's records in order and skips none. A hole below a present record is then never
  normal, so it raises an alert.
- The alert for a late record (target one minute, §3.5(3)) gives an internal id and an age. It leaves out the kind,
  which could reveal a seal.
- A screen says "Closed. The permanent record is pending" until the acknowledgement, and then "Closed and permanently
  recorded".
- A stolen worker login could acknowledge a record that it never wrote. A daily comparison with the bucket finds it.
- _Fact:_ daily Supabase backups do not hold the passwords of custom roles (_Supabase backups_). The restore script
  sets new ones first.

### Ref 7.6 How a restored database notices

_Plan:_ §3.5(3), `[M-RESTORE]`, `TS-05`.

_Facts._ `pg_control_system()` returns the cluster's `system_identifier`, and `pg_control_checkpoint()` its
`timeline_id` (_PostgreSQL system functions_). Every completed recovery from an archive starts a new timeline
(_PostgreSQL recovery_). `pg_postmaster_start_time()` says when the server started.

_Worked design._ The journal alone cannot reveal a restore when nothing newer had reached it. So one row in
_`private.database_confirmation`_ holds these three values and the table's own `oid`, as the start check last
confirmed them. Every read, command and worker compares start time and `oid`. For direct table reads the check sits in
the row policies. They do not bind `service_role`, so the server function that hands out a client with that key makes
the same check first. A physical restore starts a server, and loading a dump makes a new table with another `oid`.
Either way the restored database is closed from its first second.

1. The start check reads each organization's last place and lists the journal after it.
2. Only the start time differs and nothing is unknown: this was a normal restart. The check writes the new time, and
   work goes on.
3. Anything else counts as a restore. Every organization gets a row in _`private.tenant_restore_fences`_, and the
   replay begins.
4. The check then gives the database a new `run`. The worker sends the outbox rows that came with the backup and are
   missing in the journal, and an open seal attempt is settled as in Ref 6.4. Then the check adds a
   _`restore_started`_ record for each organization, which the worker writes at the next place that neither the
   journal nor the restored database has used. Only one database can win that place. If the old one is still alive,
   its next write meets a `412` and it stops.

**If the journal cannot be reached at that moment** and only the start time differs, this design lets work go on,
raises an alert and compares as soon as it can. A restart during a storage outage would otherwise hold up receipts. In
all other cases the database stays closed. A disk snapshot that is put back can also change only the start time, and
so can a backup that is started without archive recovery, so an installation that restores in such a way leaves this
shortcut out and takes step 2 for a restore too, unless something else proves an ordinary restart.

A failover or a major upgrade also changes one of these values, and this design treats it as a restore. A planned one
starts from a clean stop (Ref 7.8).

### Ref 7.7 Replay that only tightens

_Plan:_ §3.5(3), `[M-WORM]`, `[M-RESTORE]`, §8.1.

_Worked design._ The replay calls one small function for each kind of record. It moves a state in one direction and
does nothing if it is already there, so a second replay changes nothing. A record of a link, a membership or a grant
also holds the version that the change gave the row, such as the marker of a membership or the revision of a grant. A
row with this version or a later one stays as it is, because the change is in it already or somebody gave the right
back since. A row that the replay does change gets a version above the one in the record. No replay opens or grants
anything. A reopened period is recorded too, so that the books can be compared. Conversations are hidden first.

| Kind                                                                                                                                                                            | What the replay does                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| _`tenant_closed`_                                                                                                                                                               | Keeps the workspace closed                                                                                                                                                                                              |
| _`disposal_suppression`_                                                                                                                                                        | Marks the file or record as disposed                                                                                                                                                                                    |
| _`agent_grant_terminal`_, _`agent_grant_suspended`_, _`agent_grant_paused`_                                                                                                     | Ends, suspends or pauses the grant, and stops its queued work                                                                                                                                                           |
| _`care_case_participant_revoked`_, _`care_break_glass_opened`_                                                                                                                  | Ends the participation. Adds the emergency access to the case's history and opens nothing                                                                                                                               |
| _`wp12_donor_stop`_                                                                                                                                                             | Marks the gift as stopped and queues the check in Ref 7.11                                                                                                                                                              |
| _`account_link_revoked`_, _`membership_revoked_or_narrowed`_                                                                                                                    | Ends the link, or ends or narrows the membership, with a new marker (Ref 7.12)                                                                                                                                          |
| _`receipt_number_issued`_, _`receipt_artifact_ready`_                                                                                                                           | Lists number and fingerprint for Finance (Ref 7.10)                                                                                                                                                                     |
| _`provider_binding_version`_                                                                                                                                                    | Lists the payment account as one to reach (Ref 7.11)                                                                                                                                                                    |
| _`gl_period_closed`_, _`gl_period_reopened`_, _`gl_statement_issued`_, _`gl_manual_entry_committed`_, _`books_succession_committed`_ with its opening, _`books_writer_changed`_ | Compares with the books and reports what differs (Ref 7.14)                                                                                                                                                             |
| _`seal_intent`_, _`seal_committed`_, _`seal_aborted`_                                                                                                                           | Finishes every seal that has no undone record (Ref 6). Before any mail is sorted, the mail ids and hashes from the record go into the private reply list, also when the backup does not hold the conversation (Ref 6.9) |

Two _facts_ about closing a workspace:

- `platform.set_tenant_status` refuses every call during a restore (§6, Shared foundations), so the replay needs a
  function of its own that only a restore can run. Today `platform.set_tenant_status` returns early when the status
  stays the same. The new refusal goes before that.
- The trigger function `private.require_settled_recurring_gifts()` refuses `closed` while restored rows still show a
  running monthly gift. The restore row keeps the workspace shut meanwhile.

### Ref 7.8 Source intact, source lost, clean shutdown

_Plan:_ §3.5(3), `[M-RESTORE]`.

_Worked design._ The operator states the case, and Core checks it.

| Case           | Evidence that Core asks for                                                                                                                                                                                                                                                                                                                     |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source intact  | The old database can be read and takes no more writes, and the journal has every event of it. An event whose place the restored database has taken is recorded there at a new place. When one organization is restored (Ref 7.9), this is asked of its rows only. Ordinary work reopens once the later changes have been carried over (§3.5(3)) |
| Clean shutdown | The last record of every organization before this restore's _`restore_started`_ is a _`clean_stop`_. Care and the AI pause still wait for a person                                                                                                                                                                                              |
| Source lost    | None. Every row of the plan's table stays closed                                                                                                                                                                                                                                                                                                |

- For a clean stop, Core refuses new work, lets running transactions end and waits until every _`clean_stop`_ is
  written. An ordinary start after one adds a _`clean_start`_ record for every organization before any other work. If
  the journal is out of reach at that moment, those records only wait in the outbox. So the operator also shows, from
  the server's own logs, that Core did not run after its last _`clean_stop`_. Without that, the source counts as lost.
- Each hold is a row with restore, organization, kind and subject. A second restore makes new holds and accepts no old
  answer.

### Ref 7.9 One organization while others work

_Plan:_ §6 Stage `2B-3`, §8.1, `E3-core`, `TS-05`, `financial-pitr`.

_Fact._ Supabase can restore a backup into a new project. The copy includes the key that opens stored secrets.
Extensions that call out, such as `pg_cron` and `pg_net`, run as soon as the restore completes. Stored files are not
copied (_Supabase restore to a new project_).

_Worked design._

1. Close organization A with its restore row. B has none and notices nothing.
2. Restore into the isolated project, without provider keys, worker passwords or the journal's write key.
3. Before anybody reads the copy, a program compares A's rows by primary key and makes three lists: overwritten since,
   deleted since, added since. Care rows, the AI switch and withdrawn consents are in none of them, nor is anything
   that a restore may not undo (§3.5(3)), such as a seal, a revocation, a donor's stop, a closure, a disposal or an
   erasure.
4. A person picks from the lists. A later addition goes only if someone names it as a mistake.
5. Write the choices to the live database in short batches, with a short `lock_timeout` and every trigger on.
6. Bring back missing files from the second copy and compare their hashes.
7. Replay A's journal. The operator ends the restore.

- Leave the tables in `POSTED_IMMUTABLE_TABLES` (`scripts/verify/tenant-rls-catalog.mjs`) out of step 5. Their live
  rows are the truth. So are the posted rows and closes of the books, and the rows of agents' grants, requests and
  spending.
- Ask `private.fund_has_money_history` in the live database, because a Fund's first gift may be newer than the backup.

### Ref 7.10 Receipts

_Plan:_ §3.5(3), `[M-RESTORE]`, `[M-R1]`, `FRC`, `financial-pitr`.

**Recording without waiting.** _Worked design._ The transaction that inserts the first `public.gift_receipt_facts` row
for a number adds _`receipt_number_issued`_. `public.gift_receipt_file_finish`, which marks a file as `ready` and
knows its `sha256`, adds _`receipt_artifact_ready`_. Donor page, download and mail read only Core's own rows.

**Receipts older than the journal.** A job hashes each stored file and compares it with its row. A match is recorded,
once per file, so the job can stop and resume. A mismatch becomes a task for Finance (§3.5(3)).

**Numbers after a lost database.** For each Legal Entity, take the higher of the journal's highest number and the
restored rows' highest, and add a jump. _Example:_ the highest is 4,712 and the jump is 100,000, so the next receipt
is 104,713. An entity that issues 5,000 receipts a day would reach that number only after 20 days without a record.

_Fact._ Core refuses this jump today. `private.receipt_sequence_monotonic()` lets `next_number` change only by exactly
one. _One way out:_ a table _`private.receipt_number_restarts`_ with entity, restore, old value and new value. Only
Finance's confirmation adds a row. The trigger accepts one larger step up when the same transaction added a row with
exactly these values.

**Receipts of the lost interval.** The journal knows number, gift id and fingerprint, but neither amount nor donor.
Core fetches the payment from Stripe. Its metadata fields `asym_operation` and `asym_intake` help to match it. Finance
ties the recovered gift to the number already issued, so the donor's receipt stays valid. If the stored file still
exists and its hash matches, it can be offered again. If not, Finance has a task (§3.5(3)).

### Ref 7.11 Payment accounts and stopped gifts

_Plan:_ §3.5(3), `FRC`, `WP12`, `ADR-0015`, `financial-pitr`.

**Accounts.** Stripe lists all accounts connected to the platform (_Stripe list accounts_), and Core creates each one
with the metadata field `asym_onboarding_intent`. Compare that list with `public.payment_provider_accounts` and the
journal. An account that is not in all three becomes a hold for Finance. Accounts from before the journal are recorded
once when it starts.

**Payments.** Core's webhooks store an event for an unknown account as `ignored` and answer with success, so Stripe
will not send it again. Once the accounts are known, go through these events. For the lost interval, list events for
each connected account. Stripe keeps them for 30 days (_Stripe list events_), and older payments come from listing
PaymentIntents. An offline gift is in neither (§3.5(3)).

**Stopped gifts.** _Fact._ A monthly gift is a Stripe Subscription on the organization's account. Stripe goes on
collecting whatever state Core's database is in, so Core has to close recurring charges at Stripe.

_Worked design_ for a lost source:

1. Set `pause_collection` to `keep_as_draft` on each running subscription that Core made and that is not paused yet,
   and mark it there as paused by a restore. A pause of another origin stays as it is. The subscription's lines carry
   the metadata field `asym_line`. New invoices stay drafts. Older ones are still retried (_Stripe pause collection_),
   so switch off `auto_advance` on each open invoice too, with the same mark. Core's request
   `disable_invoice_auto_advance` does this.
2. Cancel each subscription whose stop is in the journal and that still runs. Wait for Stripe's confirmation.
3. Compare the rest. Where Stripe shows a cancellation or a pause of another origin, record it. One of Core's
   subscriptions that the database does not know becomes a task for Finance.
4. Lift the marked pause for each gift that is reconciled, with the exception below. Its drafts, and the open invoices
   with that mark, can then go on. An invoice that was already switched off stays off.

A stop that reached neither the journal nor Stripe leaves no trace in either, so their agreement does not prove that
the donor did not stop, and `FRC` keeps such a gift stopped too. In normal times the gap closes if the donor's own
request also sends the stop to Stripe before it answers. If both were out of reach before the loss, the pauses stay
until Finance has settled the lost interval. If the organization has disconnected Stripe, Core can neither pause nor
read, and Finance settles the open stops from the organization's own Stripe Dashboard.

### Ref 7.12 Memberships, links, agent grants and the AI pause

_Plan:_ §3.4(5), §3.5(3), `AG-08`, `E3-core`.

**The marker.** _Worked design._ Each membership has a value, _`authority_generation`_ (Ref 5.4), that changes
whenever its role, its administrator flag or its active state changes. Sessions, grants and prepared requests store
the value they were made under and are refused when it differs.

- A trigger on `authz.memberships` sets it and ignores any value in the statement, also from a restore script. So no
  caller can set or reset it.
- A restore writes nothing to an unchanged membership, so its sessions and grants carry on.
- A membership that a restore brings back starts above every value that a live grant, approval or session holds.
  Otherwise a counter from the backup could match an old one.

**Sign-in after a lost database.** A Supabase backup holds authentication records too (_Supabase restore to a new
project_). This design deletes the restored sessions.

**Agents.** After a lost source, every grant that has not ended is also marked _`restore_reauth_required`_. The mark
stands beside its state, so a suspended grant still needs the administrator too (Ref 4.2). Its sponsor sees it with
its limits and authorizes it again. Until then the agent can do nothing. What it spent since the backup is not known,
also after a clean shutdown, so its limit for that day counts as used.

**Prepared requests.** Each prepared request and queued agent step stores the `run` of the database it was made in
(Ref 7.6) and is refused in any other, also after a clean shutdown. A request that comes out of a backup may have been
carried out since.

**The AI pause.** _Worked design._ A pause is a row of its own with organization and restore. AI runs only when the
stored setting is on and no pause is open, so the setting is never touched. An answer names the pause that the person
saw, so it cannot end a later one. Each provider credential stores the restore in which a person last confirmed it.

### Ref 7.13 Care after a restore

_Plan:_ §3.5(3), `[M-RESTORE]`, `E3-care`, `care-pitr`, `PQ-08`.

_Worked design._ _`private.care_restore_epochs`_ gives each organization a current restore number. A care approval and
a place on a case count only if they were confirmed under that number. A restore raises it, which turns off all care
access at once. An ordinary approval made meanwhile has no confirmation, so it admits nobody yet.

**Carers and stewards.** A carer passes through _waiting_, _vouched_ and _confirmed_. The commands take one person at
a time. They compare the actor with the subject by login and by linked person, so nobody handles themselves. The
steward's page needs the steward role and no care access. The restored list of stewards may be out of date, so the
operator first records whom they asked at the organization and when.

**Source intact.** Core reads the current leads from the source and keeps them where the operator cannot see them. One
step, _Return cases to confirmed leads_, gives the same fixed answer whether it returned no case or forty, and writes
no count to a log or metric. Leads who are not yet confirmed keep waiting.

**Source lost.** For one sealed case at a time:

1. The steward sees that a case exists and who leads it, according to the restored rows. A lead whose current place on
   the case the journal shows as ended is not offered.
2. They vouch for that lead, unless they are that lead. Where two stewards are named, both vouch, but never for
   themselves (§3.5(3)).
3. The operator confirms this lead for this case. The request shows no detail of the case.
4. The lead readmits the others.

**What surfaces later.** If a sealed conversation lost its newest messages, the loss is recorded for care review
(`B-3`). A reply to a care address that the database does not know is held unread. If the journal shows a care reply
that the database lost, only that case's lead learns of it.

### Ref 7.14 The books after a restore

_Plan:_ §3.6(3), §3.6(4.9), `BK-41`, `GL-155`–`GL-164`, `VAL-16f`.

_Worked design._ The record of a manual entry holds its ids and a hash of the full entry. The memo is free text, so it
stays out, and the hash still shows a change. The record of a close or a statement holds the id, the period and the
hash of the stored file.

## Ref 8. Receipts, field accounts and expenses

This chapter shows how money events run through Core's gift records today, and one way to give each a permanent
economic record and the right receipt. It also covers the law behind disclosures, a support cycle and an expense
claim.

### Ref 8.1 How a money event moves through Core today

_Plan:_ §3.6(1), `[M-R1]`, `VAL-00D`.

_Facts about Core._ The posted tables and `public.gift_receipt_facts` are only added to.
`private.refuse_posted_fact_mutation` refuses changes.

| Event                              | Written by                                                                          | Entries                                                       | Receipt facts                                                |
| ---------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------ |
| Checkout gift posted               | `tenant_guard.auto_post_staged_gift` or `tenant_guard.approve_and_post_staged_gift` | None for the gift itself                                      | Version 1, total and deductible amount equal                 |
| Imported gift posted               | `tenant_guard.post_import_gift`                                                     | None                                                          | None                                                         |
| Refund confirmed                   | `private.book_gift_effect`                                                          | One `refund_reversal` for each line it touches                | New version, reason `refund`, or `void` when nothing is left |
| Dispute lost                       | The same function                                                                   | One `dispute_reversal` for each line                          | New version, reason `dispute` or `void`                      |
| Dispute won after a loss           | The same function                                                                   | `dispute_reinstatement`, the mirror of the loss               | New version                                                  |
| Total corrected                    | `private.write_posted_correction`                                                   | One `correction_delta` for each changed line, never fee cover | New version                                                  |
| Fund corrected                     | The same function                                                                   | Two entries on one line that cancel out                       | New version                                                  |
| Designation or anonymity corrected | The same function                                                                   | None                                                          | New version for a designation only                           |
| Imported gift voided               | The same function                                                                   | One entry that names no line                                  | None                                                         |

- The entries of a Fund correction do not name the Funds. Those stand in `posted_gift_successors`, as
  `previous_fund_id` and `fund_id`. A reader that only adds up entries sees no change.
- `posted_gift_entries.effective_at` defaults to the moment of booking. That is not an economic date.
- `source_key` ties the entries of one event together. It starts with the id of the successor, or with the provider's
  id of the refund or dispute. Money put back uses the same key with another `entry_kind`.

### Ref 8.2 One permanent economic record

_Plan:_ §3.6(1), Stage `0e`, `BK-28`, `FD-ACCT-11`.

_Worked design._ An append-only table, _`posted_gift_accounting_facts`_, gets one row for each gift line and one for
each later adjustment. An adjustment is the whole event. A total correction of two lines writes two entries and adds
one record. The amounts stay in the entries.

```sql
CREATE TABLE public.posted_gift_accounting_facts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  posted_gift_id uuid NOT NULL,
  posted_gift_line_id uuid,   -- a gift line, or
  adjustment_kind text,       -- an adjustment
  adjustment_ref text,        -- successor id, or the provider's id
  economic_date date NOT NULL,
  date_basis text NOT NULL,   -- how the date was decided
  date_time_zone text,
  donor_told_ref text,        -- the terms shown, or the receipt version
  CHECK (num_nonnulls(adjustment_kind, adjustment_ref)
    = CASE WHEN posted_gift_line_id IS NULL THEN 2 ELSE 0 END),
  UNIQUE (tenant_id, posted_gift_line_id),
  UNIQUE (tenant_id, posted_gift_id, adjustment_kind, adjustment_ref)
);  -- plus forced row-level security, and foreign keys to the
    -- tenant, the gift and the line
```

- **Same transaction.** The command that writes the line or the entries also writes the record. The second unique key
  makes a repeated provider event harmless.
- **The date of a gift line** is the gift's own `gift_date`. For checkout gifts Core takes the donation's date, or
  else the day it was created in UTC. A gift made on the evening of December 31 in Chicago can therefore carry January
  1. Core's pull request `#3511`, open when this was read, changes this to the day of payment in the Legal Entity's
     tax time zone. The record shows this through its basis and time zone. The gift keeps its date.
- **The date of an adjustment** comes from the event itself, such as the provider's confirmation or the correction
  command.
- **An open tax question** is kept apart from this record. No credit waits for its answer.

The table also touches `POSTED_IMMUTABLE_TABLES` in `scripts/verify/tenant-rls-catalog.mjs` and
`docs/security/field-policies/manifest.json`.

### Ref 8.3 One calculation of the deductible amount

_Plan:_ §3.6(1), `BA-05`, `VAL-00D`.

_Fact about Core._ The rule lives in several places. Both checkout posting commands write the total as the deductible
amount. `private.book_gift_effect` takes the benefit from version 1, as total less deductible.
`private.write_posted_correction` takes it from the version before. `private.current_receipt_source` repeats the rule
as a check and answers `inconsistent` when a version disagrees, so no file, download or mail follows.

_Worked design._ Keep the value of the benefit as a fact of its own on each version, and let one function,
_`private.compute_gift_tax_deductible_cents`_, return the larger of zero and _still refundable less benefit_. Every
place above calls it, the check included.

_Why the benefit is not derived._ The result stops at zero, so a derived benefit shrinks and never grows back. Take
the gift of `BA-05` and, as an example, correct its total twice.

| Step                     | Still refundable | Benefit | Deductible | If derived from the version before         |
| ------------------------ | ---------------- | ------- | ---------- | ------------------------------------------ |
| Issued                   | 275.37           | 30.12   | 245.25     | 245.25                                     |
| Total corrected to 20.00 | 20.00            | 30.12   | 0.00       | 0.00, which now implies a benefit of 20.00 |
| Total corrected back     | 275.37           | 30.12   | 245.25     | 255.37, which is wrong                     |

An intangible religious benefit has no amount and does not enter the calculation.

### Ref 8.4 Reversing every line in a void

_Plan:_ §3.6(1), `VAL-00D`.

_Fact about Core._ `private.write_posted_correction` inserts the `imported_void` successor first. From then on
`private.posted_refundable_balances` reads zero for every line. The entry that follows names no line.

_Worked design._ Under the gift's advisory lock, read the balance of each line first, fee cover included. Then insert
the successor, and one negative entry for each line that is not at zero. _Example:_ an imported gift of 60.00 and
40.00 was corrected to 80.00 in all. Its void writes −48.00 and −32.00, with one economic record.

### Ref 8.5 Choosing the receipt layout from the facts

_Plan:_ §3.6(1), Stage `0e`, `BA-05`.

_Worked design._ `private.receipt_file_template` takes the whole row of `public.gift_receipt_facts` in place of the
version number.

| Facts                                                        | First version | Later version |
| ------------------------------------------------------------ | ------------- | ------------- |
| Nothing to disclose                                          | 1             | 2             |
| A benefit, a gift in kind or an intangible religious benefit | 3             | 4             |
| Void                                                         | No file       | No file       |

**The callers at this commit:** `private.gift_receipt_files_seed`, `private.receipt_file_admitted`,
`public.gift_receipt_file_claim`, `private.current_receipt_file_projection` and `private.receipt_target_admission`.

**These name the columns one by one** and would drop a disclosure without an error:

- `private.append_posted_gift_successor` and `private.process_receipt_reissues`, which write a next version
- `private.serialize_receipt_fact_version`, which compares two versions
- the `facts` object that `public.gift_receipt_file_claim` returns, and `receiptFileFactsSchema` in
  `packages/api/src/receipt-files/template.ts`

**Traps**

- PostgreSQL does not look inside a function body that is written as a string (PostgreSQL dependencies). A missed
  caller therefore fails at its next run and not during the migration. A search of `pg_proc.prosrc` finds it sooner.
- `private.gift_receipt_files_seed` catches every error and only logs a warning. A mistake there shows only in a test
  that looks for the file record before any claim has run.
- `public.gift_receipt_file_claim` refuses a maximum layout above 2, and the renderer asks for its own highest
  (`RECEIPT_FILE_HIGHEST_TEMPLATE`). A renderer that knows layout 4 gets nothing until the function allows it.

### Ref 8.6 The law behind disclosures

_Plan:_ §3.6(1), §9A, `PB-1`, `BA-05`, `PQ-03`.

These are U.S. federal rules. The wording waits for the CPA and tax counsel (§9A).

- **Payments above 75 dollars that are partly a gift and partly a purchase.** The charity must state in writing that
  the deduction is limited to the payment less the value of what the donor received, with a good faith estimate of
  that value (IRC 6115). The whole payment counts, not only the deductible part (IRS Publication 1771).
- **Single gifts of 250 dollars or more.** The donor cannot deduct without a written acknowledgment. It states the
  cash amount, a description of property without its value, and whether the charity provided goods or services. If it
  did, it describes them and estimates their value (IRC 170(f)(8)).
- **Intangible religious benefits.** Where these are all the donor received, the acknowledgment says so and gives no
  value (IRC 170(f)(8)). IRC 6115 does not cover such a payment.
- **The estimate** may use any reasonable method in good faith (Treasury Regulation 1.6115-1).
- **Small tokens** can be left out, within limits that change every year (IRS Publication 1771).
- **Visibility.** The donor has to be likely to notice the statement, and small print might not do (IRS Publication
  1771).
- **Penalty** for a missing statement: 10 dollars for each contribution, up to 5,000 dollars for each event or mailing
  (IRC 6714).

### Ref 8.7 Checking that no real gift exists

_Plan:_ §3.6(1), Stage `0e`, `BD-02`, `PQ-01`.

_Worked design._ The migration takes a `SHARE ROW EXCLUSIVE` lock on each table that a gift, refund, dispute or
payment case can enter. That mode conflicts with the lock every insert takes (PostgreSQL locking). An insert under way
finishes first and is then seen. A later one waits and meets the new rules. With all locks held, the migration looks
at every table, and raises an error before it alters anything if it finds a case.

_Where to look in Core:_

- **Posted:** `posted_gifts`, `posted_gift_entries`, `posted_gift_successors`
- **On the way:** `staged_gifts`, `donations`, `payment_observations`, `payment_event_cases`, `payment_repair_cases`,
  `parked_provider_resolutions`, `private.ended_payment_handoffs`
- **Refunds and disputes:** `contribution_refund_attempts`, `gift_disputes`, `private.gift_refunds`,
  `private.posted_refund_reservations`, `private.legacy_refund_effects`

_Is it only a test?_ `donations`, `gift_disputes` and `private.gift_refunds` carry `livemode`, the provider's own mark
for real money. An imported gift has no payment record, so the missing mark proves nothing about it.

### Ref 8.8 Bringing receipts over if real gifts already exist

_Plan:_ §3.6(1), §9.2, `B-1`, `BD-02`.

The plan says when this would matter, and its migration stops on any gift. This is one way the receipts could be kept.

**What stays as it is:** every posted gift, line and entry, every version of receipt facts, every number and every
stored file, byte for byte. New records stand beside them.

1. **Give old entries their lines.** An entry without a line gets rows in _`posted_gift_entry_line_allocations`_, one
   for each line. A check at commit makes the shares add up to the entry. `private.historic_designated_balances`
   replays such entries today. The void in Ref 8.4, written as one entry of −80.00, gets −48.00 and −32.00.
2. **Hold new entries to the rule.** A `NOT VALID` check that the line is present applies to every new row and leaves
   old rows alone (PostgreSQL ALTER TABLE).
3. **Write the economic records.** A gift line takes its `gift_date`, and the basis says that it was brought over. A
   refund or dispute takes the date of the provider's event. Where only `effective_at` exists, the record waits for
   Finance.
4. **Say what is not known about benefits.** "Nothing to disclose" and "nobody recorded this" stay two different
   answers. If nobody recorded a benefit, its value for later versions is version 1's total less its deductible
   amount.
5. **Hand doubtful cases to Finance.** _`historical_gift_reconciliation_holds`_ names a posted gift or a donation and
   the question. _`historical_gift_reconciliation_dispositions`_ holds one answer for each, with the date, its basis
   and who gave it. No answer creates a gift.
6. **Compare before and after.** For each gift, compare the line balances, the receipt's amounts and number, and the
   fingerprint of its file. Any difference rolls the step back.

A gift that arrives meanwhile waits on the locks of Ref 8.7. No new version is made, so no receipt is mailed again.

### Ref 8.9 A support cycle from open to closed

_Plan:_ §3.6(2), Stage `2A-1`, `BK-26`, `ADR-0115`.

_Fact about Core._ No Field Account table exists at this commit. `openspec/contracts/field-account-operations.md`
names the states `Collecting`, `Finance review` and `Closed`.

_Worked design._ A Field Account is a list of entries that only grows. Each entry has a kind, an amount, a source and
a cycle. The balance is their sum.

- **Collecting to Finance review.** The step locks the account's own row, moves the cycle and opens the next one. An
  entry takes the same lock and joins whichever cycle is collecting, so nothing falls between two cycles.
- **Closed.** Core stores the statement, its list of entries and the retention schedule in force. Nothing joins this
  cycle again.

_Example,_ with no assessment. March opens with 200.00. Gifts add 1,200.00 and the claim of Ref 8.10 takes 137.42, so
March closes at 1,262.58. On April 4 a March gift is refunded by 50.00. The entry joins April. March still reads
1,262.58, and the balance is 1,212.58.

### Ref 8.10 A claim from photo to reimbursement

_Plan:_ §3.6(2), `UC14`, `BA-09`, `ADR-0102`, `BD-16`.

_Worked design._

| State     | What it records                                               | What moves it on                      |
| --------- | ------------------------------------------------------------- | ------------------------------------- |
| Draft     | Fields, the retention schedule in force, and any receipt file | The claimant confirms                 |
| Confirmed | A fixed version and the claimant's confirmation               | Another person approves or returns it |
| Approved  | Who approved which version, and one amount owed               | Finance records the payment           |
| Paid      | The payment's date, amount and reference                      | Nothing                               |

- **An edit after confirmation** makes a new version, which needs a new confirmation. An edit and an approval both
  lock the claim, and the approval names the version the approver saw. If the edit commits first, the approval is
  refused.
- **Two approvals, or two recorded payments.** Each claim has one amount owed, settled once. The second is refused.
- **Who may not approve** is in §3.6(2). Compare people by Party and not by login. Two logins without a shared Party
  look like two people, and Core cannot tell (§3.6(4.9)).

_Example, from `BA-09`._ The receipt says 137.42 and AI reads 173.42. The claimant corrects the figure and confirms,
and someone else approves. Core then holds one amount owed of 137.42 until Finance records its payment.

### Ref 8.11 Reading a receipt with the organization's own key

_Plan:_ §3.6(2), `AG-08`, `ADR-0099`, `ADR-0240`, `AO-1`.

_Worked design._

1. Directly before the call, check the AI switch, the credential and the file's safety result.
2. Prepare a copy without the image's metadata. A phone photo can carry the place where it was taken, which is more
   than the receipt.
3. Send only that copy and a fixed instruction. Leave out the claimant's name and the organization's list of
   categories. The model gets no tools.
4. Accept only an answer in a fixed shape: merchant, date, currency, total. Text on a receipt is data, also when it
   reads like an instruction.
5. Store the answer as a suggestion. A field joins the claim only when the person confirms it.

If AI is off, the credential is missing or the provider fails, the person sees the form to type in, with the photo
beside it once Core may show it (§3.6(2)). An answer that arrives after AI was switched off or the key was revoked is
dropped.

**The key.** `packages/api/src/email/crypto.ts` already encrypts an organization's mail key with AES-256-GCM. The same
pattern fits here, with an encryption key of its own.

## Ref 9. Books of record and releases

This chapter shows one way to record an entity's books, to change them without losing or doubling anything, and to
carry a source fact into QuickBooks Online, Xero or Native books. It ends with the vendors' limits. Postings are in
Ref 10 and restores in Ref 7.

### Ref 9.1 The record of which books are current

_Plan:_ §3.6(3), `[M-BOOKS]`, `BK-01` to `BK-09`, `BD-32`.

_Worked design._ An append-only table, _`books_of_record_successions`_, holds one row for each change of books of a
Legal Entity.

- **What a row holds:** the entity, a number that counts up by one, the row before it, the new state, the outside
  company or Native book, the opening date, the packages, the approvals and the outcome of every open item.
- **Current books** are the row with the highest number. The next row shows when a former period ended, so no row is
  updated.
- **No row:** Not managed in Core.
- **No fork.** The row before is unique, so two changes cannot follow the same books.
- **One company, one entity.** A separate private table claims an outside company by provider, environment and company
  id. The claim is unique across tenants. The refusal says only that this company cannot be connected (`BA-01`).

**The lock.** One row in _`accounting_entity_locks`_, owned by accounting, for each entity that keeps or rehearses
books. The first change of books or rehearsal creates it. A change of books or of writer locks it `FOR UPDATE`. A
release or an entry in the books takes it `FOR SHARE` and reads the current row again after it has the lock.

_Reason._ Posting a gift locks the entity's row in `legal_entities`, directly (as `tenant_guard.post_import_gift`
does) or through a foreign key. If accounting held that row, a gift would wait for the books (`BK-27`).

### Ref 9.2 Changing books, step by step

_Plan:_ §3.6(3), `BK-06` to `BK-09`, `BK-36` to `BK-40`, `BK-43`.

_Worked design._

1. **Propose.** Record the intended state, company or book, and opening date. From here on, new source facts wait, and
   no release is made for them. A release names its books from the start, so it is made once the books are known.
2. **Finish.** Workers complete the deliveries that had started and read them back.
3. **List.** Core proposes an outcome for every open item (Ref 9.3).
4. **Preview.** It shows the opening, the open items and their outcomes. The approval covers a fingerprint of all
   this, and any change voids it. The plan says who approves.
5. **Commit.** In one transaction, under the entity's lock: check the fingerprint, add the succession row, and add the
   event for the outside journal.
6. **Release.** Each waiting fact is settled by what the opening already holds (Ref 9.8). What it does not hold is
   released to the new books once the journal has the event. So no outside company holds entries from a change that a
   lost database cannot prove.

**Races and crashes**

| Case                                    | How it ends                                                                                                       |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Approval against abandoning             | Both take the lock. The second sees the first and is refused                                                      |
| A worker still holds old work           | It compares its succession number under the lock and is refused                                                   |
| A delivery is under way at the provider | Its attempt was recorded before the call, so step 3 lists it as unknown                                           |
| A crash before step 5                   | The entity still has its old books. The change resumes, or is abandoned and the waiting facts go to the old books |
| A crash after step 5                    | The new books are current. Step 6 runs again and creates nothing twice                                            |

### Ref 9.3 A named outcome for every open item

_Plan:_ §3.6(3), `BK-09`, `BK-40`.

_Worked design._

| Outcome        | When it fits                                                                                         | What happens                                                                                                                       |
| -------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Confirmed      | Read back in the old books                                                                           | It stays there                                                                                                                     |
| Never received | Core's own records show no attempt and no download, and no restore has left a gap in them (Ref 9.11) | It moves. One transaction records that the old release was never delivered and passes its claim to a new release for the new books |
| Carried        | An amount is still open, such as an unpaid reimbursement                                             | It enters the opening once, as a balance                                                                                           |
| Stays behind   | A package was downloaded and nobody can prove that it was not loaded                                 | The new books do not book it again. Finance records what became of it                                                              |
| Exception      | An attempt has no known result                                                                       | It is held and does not move                                                                                                       |

_Reason._ A downloaded file can be loaded a month later. When an entity leaves Native, Native stays current until
every open item can be carried (§3.6(3)).

### Ref 9.4 An opening

_Plan:_ §3.6(3), §9.7, `BK-34` to `BK-36`.

**What an opening package can hold:** a trial balance by Fund, account and net-asset class. Open bank items, payables,
receivables and amounts in transit. Payroll liabilities. Donor restrictions and board designations with their
evidence. The asset list. Everyone who can write to the old books, and every downloaded package without a confirmed
result.

**Starting from nothing.** The plan lists what Core checks and what a person attests. The check runs again at the
commit. Giving never waits for it. A gift dated on or after the opening and posted a moment later is an ordinary gift
in the new books.

_Example of a mid-year opening._ On January 1 an entity has net assets of 1,000.00. By June 30 it has earned 600.00
and spent 400.00, and it holds 1,200.00 in cash. The opening on July 1 is `Dr Cash 1,200.00 / Cr Net Assets 1,200.00`.
Bringing in the 600.00 and the 400.00 as well would make net assets 1,400.00.

### Ref 9.5 From a source fact to the books

_Plan:_ §3.6(3), Stage `2A-2`, `BK-10` to `BK-14`, `BK-28`.

_Worked design._ A release has two parts that never change (§3.6(3)), and a claim that is written with them.

- **What happened:** the source fact with its version, its true economic date from Ref 8.2, the entity, the currency,
  and the books and writer it belongs to.
- **The balanced effect:** lines with an account role, a Fund, a class, and a debit or a credit.
- **The claim:** one row for each unit of the source fact that the release books. It is unique by entity, kind of
  fact, occurrence, correction number and role. Only a "never received" item passes its claim on (Ref 9.3).

A release and an import that name the same fact race for one unique claim, and one is refused.

**Corrections** name the release they follow. That reference is unique, so a chain cannot fork. If two arrive
together, the second is worked out again from the new end of the chain.

_Example, the plan's gift._ External balances for the entity, and Native in every Fund.

| Line                 | External                         | Native                       |
| -------------------- | -------------------------------- | ---------------------------- |
| Bank                 | Dr 97.00                         | Dr 60.00 in A, Dr 37.00 in B |
| Processing cost      | Dr 3.00, Fund B                  | Dr 3.00 in B                 |
| Contribution revenue | Cr 60.00 Fund A, Cr 40.00 Fund B | Cr 60.00 in A, Cr 40.00 in B |

**Three ways out**

- _Native:_ the entry commits in the same database, with no delivery.
- _Direct:_ a worker records an attempt, calls the provider and reads the result back.
- _Import package:_ a fixed file with control totals. Every download returns the same bytes and proves nothing about
  loading.

A failure does not switch a release to another way.

### Ref 9.6 Reading back, and results nobody knows

_Plan:_ §3.6(3), Stage `2A-2` item 3, `AG-07`, `BA-01`.

_Worked design._ Each release carries a short mark of its own, which is written into the outside document. Reading
back compares company, date, accounts, Funds, amounts and mark.

| After the call                                            | State                        | Next step                                                      |
| --------------------------------------------------------- | ---------------------------- | -------------------------------------------------------------- |
| The provider answers with an id, and the document matches | Confirmed                    | None                                                           |
| The provider refuses the content                          | Refused                      | Fix the cause. A wrong mapping takes a new release (§3.6(4.7)) |
| No answer                                                 | Not yet known                | Search for the mark. If it is found and matches, confirmed     |
| No answer, and the mark is not found                      | Still not yet known          | Look again later, and show it to Finance. Do not send again    |
| The document was changed or deleted in the outside books  | Confirmed, with a difference | Show both versions, and overwrite nothing                      |

_Reason._ The first request may still be on its way when the search finds nothing.

### Ref 9.7 One writer for each kind of fact

_Plan:_ §3.6(3), `BK-15` to `BK-18`, `ADR-0058`.

_Worked design._ _`posting_owner_transitions`_ holds a list of writers for each entity and kind of fact.

- The change happens under the entity's lock, after the old writer has finished its work.
- The boundary belongs to whole occurrences. A payout, a deposit or a claim goes to one writer completely, also when
  its dates lie on both sides.
- When a manual entry or an import books a source fact, the person picks that fact. Core then takes the same claim as
  in Ref 9.5.
- Core cannot lock another program or a bookkeeper out of an outside company. Reading the company regularly can show a
  double booking.

### Ref 9.8 Four cases that cross an opening

_Plan:_ §3.6(3), `BK-38`, `BA-14`.

_Example, with the amounts of `BA-14`._ External books end and Native books open on July 1. A June gift of 100.00 less
3.00 has not been paid out. An identical gift follows in July.

1. **A payout that spans the opening.** The opening carries +100.00 and −3.00, so 97.00 is at the processor. July's
   gift adds 97.00. The payout of July 2 moves 194.00 through transit once.
2. **A refund of an earlier gift.** The refund of 20.00 is a new event in July and books −20.00 of revenue in the
   current books. It names the evidence of the June gift. Across both books the gift comes to 80.00.
3. **A gift staged before and approved after.** What the opening already holds decides. If it holds the gift as
   revenue, there is no new income. If it holds the cash as a liability, the release debits the liability and credits
   revenue. If it holds neither, the gift is booked once, in the current books.
4. **A correction of something the former books booked.** The release books only the difference, in the current books.
   It joins the one chain of corrections and names the entry in the former books. If Core has no release for that
   entry, a checked reference to the outside document takes its place.

### Ref 9.9 Shadow books

_Plan:_ §3.6(3), `BK-05`, `BK-34`, `BA-14`.

_Worked design._ A shadow book carries a mark that is set when it is created and stays. Because of the mark, its
claims go to a space of their own, and statements and delivery are refused. The real book is a new book that starts
with its opening, so nothing a rehearsal did can count.

A rehearsal writes only to its own book, so its failure touches no delivery.

### Ref 9.10 Leaving Native

_Plan:_ §3.6(3), `BK-40`, `BK-42`, `BA-14`.

_Example of a carried item._ A reimbursement of 300.00 is expensed on March 25. The entity leaves Native on April 1,
and Finance records the payment on April 5. The opening that the accountant enters in the new books holds the 300.00
as owed. The payment books `Dr Reimbursement Payable 300.00 / Cr Bank 300.00`. Booked as an expense, it would make a
cost of 300.00 read 600.00 across both books.

**What lets another installation check the closing package:** the chart, the Funds, every entry with its lines, the
closes, the issued statements and the open items, with a count, a total and a fingerprint for each file.

### Ref 9.11 Releases after a restore

_Plan:_ §3.6(3), §3.5(3), `BK-41`.

- **Finding what the lost interval released.** A search in the outside company for marks (Ref 9.6) that the restored
  database lacks gives Finance a starting list. It misses a package that was downloaded and not yet loaded.
- **The connection may need a new sign-in.** Both vendors replace the refresh token over time (Intuit tokens, Xero
  tokens), so a backup can hold an old one. Reconnecting the same company is not a change of books.

### Ref 9.12 What QuickBooks Online and Xero allow

_Plan:_ §3.6(3), Stage `2A-2` item 3, `BK-11`.

_Facts, read on 22 December 2026._

|                      | QuickBooks Online                                                                                                          | Xero                                                                                                           |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Rate for one company | 500 requests a minute, and 10 a second for one app (Intuit limits)                                                         | 60 calls a minute, 5 at once, and 1,000 or 5,000 a day by plan (Xero limits)                                   |
| Too many             | HTTP 429, wait 60 seconds                                                                                                  | HTTP 429, with `Retry-After`                                                                                   |
| Repeat protection    | `requestid`, up to 50 characters (Intuit request ids)                                                                      | `Idempotency-Key`, up to 128 characters, kept for 6 minutes (Xero idempotency)                                 |
| Where Funds can go   | Classes and locations, 40 in all on Plus, none on Simple Start and Essentials, unlimited on Advanced (Intuit usage limits) | Two active tracking categories, and two on one line. 100 options each is a recommended ceiling (Xero tracking) |
| Sign-in              | Access token 60 minutes, refresh token 100 days (Intuit tokens), five years in all (Intuit OAuth)                          | Access token 30 minutes, refresh token 60 days, replaced at each use (Xero tokens)                             |
| Permission           | One scope for all accounting data (Intuit scopes)                                                                          | Separate scopes, such as `accounting.manualjournals` and `accounting.banktransactions` (Xero scopes)           |

**What follows for a design**

- **`requestid` and `Idempotency-Key` do not settle an unknown result** (Ref 9.6). After 6 minutes the same key
  creates a second document in Xero (Xero idempotency). Intuit's page names no period.
- **The mark of a release** fits in QuickBooks Online's `DocNumber`, which holds 21 characters (Intuit request ids).
  In Xero, a manual journal can be searched by its `Narration` (Xero manual journals).
- **A Xero manual journal cannot post to a bank account,** nor to accounts receivable or payable (Xero manual
  journals). A gift can go to a clearing account, and the payout then becomes a bank transaction of type `RECEIVE`
  (Xero bank transactions).
- **A QuickBooks Online journal line on accounts receivable needs a customer,** and one on accounts payable needs a
  vendor (Intuit journal entry).
- **A Fund can fail to fit,** as on Essentials. Core refuses an External release that would lose it (§3.6(3)), so
  check this when connecting.
- **Refreshing a token** is safest under one lock for each connection. Two workers that refresh at once can leave the
  older token stored, which Xero accepts for 30 minutes more (Xero tokens).

## Ref 10. The native ledger: rules and postings

This chapter shows one way to store entries so that PostgreSQL itself keeps them balanced, and what the common
postings look like in cents. It names the standard behind each rule and lists the choices of each entity's CPA. Daily
work, close, statements and permissions are in Ref 11, releases and changes of books in Ref 9.

### Ref 10.1 The data

_Plan:_ §3.6(4.2), §3.6(4.3), `GL-006`–`GL-016`, `GL-040`–`GL-043`.

**Core today.** Core has no ledger tables. For the bridge from gifts:

- `public.posted_gifts` and `public.posted_gift_lines` hold a gift and its lines in cents. A line names exactly one of
  `fund_id` and `missionary_id`. A line for a worker therefore has no Fund, and the bridge needs a map to a program
  Fund.
- `public.posted_gift_entries` holds signed corrections, refunds and disputes (`entry_kind`, `amount_delta_cents`).
  Its `posted_gift_line_id` may be null, which Stage `0e` deals with (§3.6(1)).
- `restriction_class` on `public.funds` knows only `unrestricted` and `purpose_restricted`. It cannot express a time
  or money kept for ever, and a Fund's settings never decide what a donor meant (§3.6(4.3)).
- `DEFERRED_EVENT_TYPES` in `packages/api/src/stripe/payment-event-types.ts` lists `charge.dispute.funds_withdrawn`
  and `charge.dispute.funds_reinstated`. Nothing stores the processor's balance transactions yet, so fees and dispute
  cash have no source fact until `PW-01`.
- `public.support_assignments` assigns Support conversations. It is not a missionary's support assignment.

**Worked design.** Tenant and Legal Entity keys, row security and indexes are left out here. Everything hangs on
_`gl_books`_, one row for each set of books.

- _`gl_accounts`_: code and name, which may change, plus `account_type` and _`account_role`_, which lock on first use.
- _`gl_fiscal_periods`_: first and last day, state, year. An exclusion constraint refuses overlaps.
- _`gl_journal_entries`_: date, period, kind, source key, content digest, number of lines.
- _`gl_journal_lines`_: one amount on one side, with account, Fund and class. Tags hold the restriction, function,
  Schedule F region, support assignment, CRM Party key, and a foreign amount in its own unit, with the decimal places
  from `public.currency_metadata`.
- _`gl_restriction_schedules`_: one distinct set of donor terms in one Fund, with purpose, dates and evidence.
- _`gl_releases_of_restriction`_: the restriction, the expense line or date, the amount, who judged it.
- _`gl_board_designations`_ and _`gl_interfund_advances`_: the resolution or authorization, amount and dates.
- _`gl_entry_links`_: which entry reverses, corrects or pays which.

Reasons:

- **The restriction sits on the line.** What is left is the sum of its lines, so no stored balance can drift.
- **A board designation is a record and not an entry.** Only an opening or a prior-period adjustment posts straight to
  net assets (§3.6(4.2)).
- **The source key names the real event.** For a gift it is the release. For a pay run it is employer, pay date and
  run number, because a file name would let the same run in twice (`GL-075`).
- **The digest separates a repeat from a conflict.** The same key returns the first entry if the digest matches, and
  is refused if not (`GL-015`, `GL-016`).

### Ref 10.2 Letting PostgreSQL keep the balance

_Plan:_ §3.6(4.2), §3.6(4.6), `GL-008`–`GL-016`, `GL-019`, `EMP-01`.

A `CHECK` sees only its own row (_PostgreSQL constraints_), so the sum of an entry needs a trigger at commit. A
trigger on the header alone would miss a line added a day later. So the header here says how many lines there are, and
each line takes a numbered slot.

```sql
create table gl_journal_lines (
  entry_id uuid not null, book_id uuid not null, line_count smallint not null,
  line_slot smallint not null check (line_slot between 1 and line_count),
  account_id uuid not null, account_type text not null, account_role text not null,
  fund_id uuid not null, restriction_schedule_id uuid,
  debit_minor bigint not null default 0, credit_minor bigint not null default 0,
  net_asset_class text check (net_asset_class in ('without_donor', 'with_donor')),
  functional_class text,  -- program, management, fundraising or cost_pool
  primary key (entry_id, line_slot),
  check ((debit_minor > 0 and credit_minor = 0) or (credit_minor > 0 and debit_minor = 0)),
  check ((account_type in ('asset', 'liability')) = (net_asset_class is null)),
  check ((net_asset_class is not distinct from 'with_donor')
         = (restriction_schedule_id is not null)),
  check ((account_type = 'expense') = (functional_class is not null)),
  check (account_type <> 'expense' or net_asset_class = 'without_donor'),
  foreign key (entry_id, book_id, line_count)
    references gl_journal_entries (id, book_id, line_count),
  foreign key (book_id, account_id, account_type, account_role)
    references gl_accounts (book_id, id, account_type, account_role));
```

The header has `check (line_count >= 2)` and a source key that is unique in its book. One deferred trigger does the
rest:

```sql
create function check_entry_complete() returns trigger language plpgsql as $$
begin
  if (select count(*) from gl_journal_lines where entry_id = new.id) <> new.line_count then
    raise exception 'entry % does not have all its lines', new.id;
  end if;
  if exists (select 1 from gl_journal_lines where entry_id = new.id
             group by fund_id having sum(debit_minor) <> sum(credit_minor)) then
    raise exception 'entry % does not balance in every Fund', new.id;
  end if;
  if exists (select 1 from gl_journal_lines
             where entry_id = new.id and account_role = 'restriction_release'
             group by fund_id having sum(debit_minor) <> sum(credit_minor))
  or exists (select 1 from gl_journal_lines
             where entry_id = new.id and account_role = 'fund_transfer'
             group by net_asset_class having sum(debit_minor) <> sum(credit_minor)) then
    raise exception 'entry % changes a class or a Fund it may not change', new.id;
  end if;
  return null;
end $$;
create constraint trigger gl_entry_complete after insert on gl_journal_entries
  deferrable initially deferred for each row execute function check_entry_complete();
```

The sketches are meant to refuse a missing line, a late line, a repeated source key, a zero amount, and opposite
errors of one cent in two Funds.

- **A late line fails.** Every slot is taken, a slot above the count breaks the `CHECK`, and another count breaks the
  foreign key.
- **An account's type and role lock themselves,** because the foreign key refuses a change once a line refers to them.
- **Nulls are the usual leak.** A `CHECK` passes on null, and a composite foreign key with a null column is not
  checked by default. So key columns are `not null`.
- **The count also covers row security.** If a policy hides lines from the function, the entry fails.

**No change after posting.** Core has the pattern: `private.refuse_posted_fact_mutation()` protects posted gifts with
row and truncate triggers set to `ENABLE ALWAYS`. A data-only load with `--disable-triggers` skips them
(_pg_restore_), so a restored copy is proved by checking every entry against its source or the outside journal (Ref
11.13).

**Periods.** A foreign key to the period's id, first and last day, plus a `CHECK`, keeps an entry's date inside its
period. The exclusion constraint uses `btree_gist`, which no migration in Core creates today.

**Races, and how each one ends**

- _Posting against close._ See Ref 11.7.
- _Two uses of one restriction._ Each locks the restriction's row, inserts its lines, and then runs the test below in
  a new statement, which under `READ COMMITTED` sees what the other one committed (_PostgreSQL isolation_). In `BA-11`
  the second one finds too little and rolls back.
- _Two restrictions, one expense._ Both also lock the expense line and compare all releases against it with what the
  expense is after corrections.
- _Deadlocks._ One lock order for all commands helps: the row in _`accounting_entity_locks`_ (Ref 9.1), period,
  restrictions by id, expense lines by id, bank or processor account.

The test covers the entry's own date and every later one (§3.6(4.6)):

```sql
select min(balance) >= 0 from (
  select e.accounting_date,
         sum(sum(l.credit_minor - l.debit_minor)) over (order by e.accounting_date) as balance
  from gl_journal_lines l join gl_journal_entries e on e.id = l.entry_id
  where l.restriction_schedule_id = $1 group by e.accounting_date) by_day
where accounting_date >= $2;
```

_Example._ 800.00 arrives on January 5 and 500.00 is released on January 20. A transfer of 400.00 dated January 10
would leave −100.00 on January 20, so it is refused. A reduction from Giving skips the refusal and sets a flag
(§3.6(4.3)).

### Ref 10.3 A small chart for the examples

_Plan:_ §3.6(4.2), §9.7, `GL-007`.

- **Assets:** bank, processor clearing, payouts in transit, disputed money, promises receivable, due from Funds,
  donated supplies. The first three count as cash (§3.6(4.8)), and disputed money does not (§3.6(4.4)).
- **Liabilities:** accounts, reimbursements, grants and payroll payable, accrued costs, refundable advance, money held
  for others, due to Funds.
- **Net assets:** without and with donor restrictions.
- **Income:** contributions, gifts in kind, service fees.
- **Moves,** which are not income: restriction release, Fund transfer.
- **Expenses:** program, salaries, grants, processor fees, dispute fees, bank fees, donor benefits.

In the tables, **(w)** means _without_ and **(r)** means _with donor restrictions_. Amounts are U.S. dollars. Amounts
without a plan section or a test are examples only, and so are the Funds and policies.

### Ref 10.4 Gifts, fees, payouts and disputes

_Plan:_ §3.6(3), §3.6(4.2), §3.6(4.4), `GL-010`, `GL-050`–`GL-053`, `GL-087`, `GL-088`, `PW-01`.

| Event                                          | Fund      | Debit                     | Credit                    |
| ---------------------------------------------- | --------- | ------------------------- | ------------------------- |
| Gift of 250.00 with 8.00 fee cover             | General   | Processor clearing 250.00 | Contributions (w) 250.00  |
|                                                | Fee cover | Processor clearing 8.00   | Contributions (w) 8.00    |
| Processor keeps 7.78, which General bears here | General   | Processor fees (w) 7.78   | Processor clearing 7.78   |
| Payout of 250.22 leaves the processor          | General   | Payouts in transit 242.22 | Processor clearing 242.22 |
|                                                | Fee cover | Payouts in transit 8.00   | Processor clearing 8.00   |

When the payout reaches the bank, the same shares move from transit to bank.

**Refund and correction** (`BA-02`). A gift of 60.00 and 40.00 has its first destination corrected and then 30.00
refunded. The correction debits contributions and credits clearing 60.00 in the old Fund, and does the opposite in the
new one. The refund debits contributions and credits clearing 18.00 and 12.00. The Funds end at 42.00 and 28.00. If
the payout has already gone, the correction leaves −60.00 and +60.00 at the processor. The next payout that is proved
to sweep everything moves both to the bank (§3.6(4.4)).

**Splitting a payout** (`GL-052`). Give each Fund with a positive, available balance its share rounded down to the
cent, then hand out the cents left over by largest remainder, with ties by a stable key such as the Fund's code.
_Example._ A payout of 77.01 over balances of 50.00, 45.00 and 30.00 gives 30.81, 27.72 and 18.48. A failed payout
reverses the same shares and is not split afresh.

**Disputes.** One entry for each fact works in any order of arrival. The gift is that of `BA-04`. Each entry below
splits into 60.00, 39.00 and 1.00 of fee cover in the gift's own Funds.

| Fact                                         | Debit                     | Credit                    | Disputed money after it |
| -------------------------------------------- | ------------------------- | ------------------------- | ----------------------: |
| Processor takes the money                    | Disputed money 100.00     | Processor clearing 100.00 |                  100.00 |
| Giving records the loss                      | Contributions 100.00      | Disputed money 100.00     |                    0.00 |
| Processor returns the money after a late win | Processor clearing 100.00 | Disputed money 100.00     |                 −100.00 |
| Giving restores the gift                     | Disputed money 100.00     | Contributions 100.00      |                    0.00 |

- A win without a loss uses only the first and third rows. Revenue never moves.
- The notice of a dispute posts nothing (`BA-04`). The first entry waits for the processor to take the money.
- The dispute fee of 15.00 is its own entry against clearing, in the Fund that bears it.
- Stripe says that the disputed amount can be lower or higher than the original charge (_Stripe disputes_). An excess
  belongs to no gift line, and the plan holds such a debit unless a confirmed rule covers it (§3.6(4.4)).

### Ref 10.5 Restrictions, transfers, advances and deficits

_Plan:_ §3.6(4.3), `GL-042`–`GL-048`, `GL-053`, `GL-054`, `GL-067`.

| Event                                    | Fund         | Debit                     | Credit                    | Restriction left |
| ---------------------------------------- | ------------ | ------------------------- | ------------------------- | ---------------: |
| Gift of 900.00 for clinic supplies       | Clinic       | Processor clearing 900.00 | Contributions (r) 900.00  |           900.00 |
| Bill for supplies                        | Clinic       | Program (w) 640.00        | Accounts payable 640.00   |           900.00 |
| Release for that bill                    | Clinic       | Release (r) 640.00        | Release (w) 640.00        |           260.00 |
| Supplies bought by General               | General      | Program (w) 100.00        | Accounts payable 100.00   |           260.00 |
| Release for that purchase                | Clinic       | Release (r) 100.00        | Release (w) 100.00        |           160.00 |
| Transfer to a Fund with equivalent terms | Clinic       | Transfer (r) 150.00       | Processor clearing 150.00 |            10.00 |
|                                          | Clinic North | Processor clearing 150.00 | Transfer (r) 150.00       |                  |
| Refund of 90.00 of the gift              | Clinic       | Contributions (r) 90.00   | Processor clearing 90.00  |           −80.00 |

The receiving line names a restriction with the same terms in its own Fund. The refund posts because it comes from
Giving, and the −80.00 is flagged for correction before the close (§3.6(4.3)). General's purchase leaves Clinic with
100.00 more (w) and General with 100.00 less. The release moved no cash.

**A purpose met before the gift.** _Example._ Clinic spends 300.00 in March, with nothing to release. In April a donor
gives 300.00 for "the March clinic costs", which posts as (r). Whether the March expense can release it is for the
entity's CPA (§9.7). If it can, the release is dated no earlier than the gift. If it cannot, the 300.00 waits for a
later expense.

**Time.** _Example._ 1,200.00 arrives in December 2026 for use in 2027. It posts as (r). On January 1, 2027 a release
of 1,200.00 moves it to (w). An expense in December does not, because the money is unavailable until the time has
passed (ASC 958-205-45-11). If the donor also named a purpose, January 1 alone releases nothing (`GL-045`).

**Board designation.** _Example._ The board sets aside 2,000.00 for a roof. The design adds a record and no entry, and
compares it at close with net assets (w).

**Advance between Funds.** _Example._ General lends Relief 500.00. General debits due from Funds and credits bank
500.00. Relief debits bank and credits due to Funds 500.00. The entity's bank and totals do not change.

**Deficit.** _Example._ Relief holds 120.00 under a restriction and its bill of 200.00 has left the bank. The payment
posts in full, and Relief's bank share of −80.00 is flagged. The release stops at 120.00, which leaves 0.00 (r) and
−80.00 (w). Borrowing the 80.00 is an advance and needs authorization (§3.6(4.3)).

### Ref 10.6 Support, agency and payroll

_Plan:_ §3.6(4.3), §3.6(4.5), `GL-055`, `GL-056`, `GL-068`, `GL-075`, `GL-081`, `GL-091`.

**Mapping support.** One way is a table with versions that maps assignment and accepted terms to a program Fund and a
class. The entry keeps the version it used. In `BA-01`, 73.19 debits clearing and credits contributions in the program
Fund, and names the assignment.

**Assessment.** Without a recorded policy there is no entry (`GL-091`). _Example of one policy,_ for support without
donor restrictions: an assessment of 50.00 is a Fund transfer. The program Fund debits transfer (w) and credits bank
50.00, and General does the opposite. Income and expense do not change. Such a transfer cannot lift a donor's
restriction (`GL-042`), so restricted support depends on the terms the donor accepted.

**Agency.** _Example._ A donor gives 300.00 to pass on to another ministry, and the policy says that the organization
is only an agent. Clearing is debited and money held for others credited 300.00. Paying it on debits the liability
300.00, and credits bank 285.00 and service fees (w) 15.00. None of it is contribution income. FASB's own example also
shows a retained fee as revenue (ASC 958-605-55-85).

**Payroll file.** _Example._ Salaries of 3,000.00 program and 1,000.00 management plus 306.00 employer tax are debits
of 4,306.00. The credits are net pay of 3,200.00 and 1,106.00 withheld or owed. If the file splits people over several
Funds, its liabilities need the same split, because every Fund balances (`GL-011`).

### Ref 10.7 Promises, conditions, benefits and gifts in kind

_Plan:_ §3.6(4.5), §9.7, `GL-058`, `GL-083`, `GL-089`.

_Example._ A donor promises 1,800.00 without conditions, in three installments within a year. The first is paid
through Giving.

| Event                                               | Debit                        | Credit                     |
| --------------------------------------------------- | ---------------------------- | -------------------------- |
| Finance records the promise                         | Promises receivable 1,800.00 | Contributions (r) 1,800.00 |
| Giving posts the payment as a new gift              | Processor clearing 600.00    | Contributions (w) 600.00   |
| Finance moves it to the promise, citing the payment | Contributions (w) 600.00     | Promises receivable 600.00 |
| The installment falls due                           | Release (r) 600.00           | Release (w) 600.00         |

Contributions stay at 1,800.00, the receivable is 1,200.00, and net assets are 1,200.00 (r) and 600.00 (w). Promise
and payment are in the same Fund here. The third entry debits the class that Giving's entry credited. The fourth
carries the due date, even if the money comes late.

**Discount.** _Example_ at an assumed rate of 4%: 1,000.00 due in two years is recorded at 924.56. The discount of
75.44 unwinds as 36.98 in the first year and 38.46 in the second, both as contributions and not as interest. A promise
due within a year may be recorded without a discount (_FAS 116_).

**Condition.** _Example._ 5,000.00 with a condition debits clearing and credits refundable advance. Once the condition
is met or waived, the advance is debited and contributions credited.

**Benefit received.** _Example._ A donor gives 150.00 and gets a meal worth 45.00 that costs 28.00. The gift posts at
its gross 150.00. The meal is a separate cost of 28.00 under donor benefits. The deductible amount on the receipt is
105.00. The law requires a disclosure when such a payment exceeds 75 dollars (_IRS quid pro quo_).

**Gift in kind.** _Example._ Supplies worth 400.00 debit donated supplies and credit gifts in kind. Using them debits
program and credits donated supplies. The receipt gives no dollar value (§3.6(1)), so the 400.00 comes from Finance's
own valuation evidence. The entry names the gift it books (§3.6(3)).

### Ref 10.8 Earlier years and the wire of `UC20`

_Plan:_ §3.6(4.5), §3.6(4.7), `GL-014`, `GL-022`, `GL-062`–`GL-065`, `GL-069`.

**An error in an earlier Native year.** _Example._ A cost of 480.00 of December 2027 was booked in Clinic and belongs
to General. It is found in May 2028. After reopening, an exact reversal in Clinic and a linked new entry in General
both carry the December date. The later periods are closed again in order (`GL-021`).

**An error from before the Native books.** _Example._ A cost of 350.00 was never in the opening. The entry debits net
assets (w) 350.00 and credits accrued costs. Its kind, _`prior_period_adjustment`_, gives it its own line beside the
opening balance.

**The wire** (`UC20`, `BA-12`):

| Event                                                                | Debit                                                                  | Credit                                     |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------ |
| The promise to the partner becomes unconditional and is communicated | Grants (w) 1,000.00                                                    | Grants payable 1,000.00                    |
| The bank debits the wire                                             | Grants payable 1,000.00 and, by the sample policy, bank fees (w) 25.00 | Bank 1,025.00                              |
| The bank credits the partial return                                  | Bank 65.79                                                             | The account that the entity's policy names |

The bank is down 959.21. The yen amounts are evidence beside the entries. The missing 3,000 JPY has no entry, and the
books keep no rate to turn it into dollars. Japan is in the region _East Asia and the Pacific_. The bank fee carries
the region too, because the IRS counts such fees among a region's expenditures (_IRS Schedule F_).

### Ref 10.9 The standards behind the rules

_Plan:_ §3.6(4.1), `GL-002`, `GL-003`.

Read in _ASU 2016-14_, _ASU 2018-08_ and _ASU 2020-07_, and for ASC 720-25 in _PwC contributions made_. ASU 2016-14
numbers the statement of activities 958-225. Later text points to 958-220 (_PwC restrictions_).

- **Expenses reduce (w).** Only investment expenses differ, and they are netted against the return (ASC 958-225-45-7).
  One analysis shows every other expense by kind and function (ASC 958-720-45-15).
- **A restriction ends** when its time passes, its purpose is met, or both. With several terms the last one counts
  (ASC 958-205-45-9). The release is shown apart from other transactions (ASC 958-605-45-7).
- **Restricted first.** An expense meets the restriction whichever money paid for it, unless another specific outside
  source is directly tied to it (ASC 958-205-45-11).
- **Buildings and equipment.** Released in full when placed in service, unless the donor set a period of use (ASC
  958-360-45-1A).
- **Same-period choice.** Allowed if investment income is treated alike, consistently and with disclosure (ASC
  958-605-45-4A).
- **Loans between Funds** are labelled and cancel in the totals (ASC 958-210-45-2).
- **Board designations** are part of (w), and their amounts and purposes are disclosed (ASC 958-210-45-11, 50-3).
- **Conditions.** A barrier plus a right of return makes a condition. Cash received early is a liability (ASC
  958-605-25-5A, 25-13).
- **Promises for later.** A future due date implies a time restriction, unless the donor meant the money for now (ASC
  958-605-45-5).
- **Discount and shortfall.** The unwinding discount raises (r) if the promise is restricted. A shortfall in (r) is a
  loss and not an expense (ASC 958-310-45-2, 45-3).
- **Agent.** Money accepted for a named beneficiary is a liability from the start (ASC 958-605-25-24). If the donor
  explicitly lets the organization choose another beneficiary, it is a donee (_FAS 136_, paragraph 12).
- **Gifts in kind** have their own line and are disclosed by category, with how they were valued (ASC 958-605-45-7A,
  50-1A).
- **Outgoing grants.** An unconditional promise is an expense and a payable when made (ASC 720-25-25-1).
- **Earlier errors.** The periods shown are restated and the first opening balance adjusted (_FAS 154_, paragraph 25).

_Tax is a separate question._ For a deduction, the IRS asks whether the organization has full control of the money and
discretion over its use (_IRS donor control_). That does not decide the class in the books.

### Ref 10.10 What each entity's CPA settles

_Plan:_ §9.7, §9A, `PQ-04`, `GL-046`, `GL-055`, `GL-068`.

These are common options, in no order of preference. Openings are in Ref 9 and reports in Ref 11.

- **Which Fund bears the processor's fee.** _General:_ gifts reach their Funds whole. _The gift's own Fund:_ each Fund
  shows its cost. _Fee cover first:_ what donors added is used first, and the rest still needs a Fund.
- **How pooled cash is shared.** _Interest and charges to General_ is simple. _By average share_ is closer to the
  source and more work.
- **Advances between Funds.** _None:_ a deficit waits for a transfer or a gift. _Allowed:_ the policy sets a limit,
  and says when an unpaid advance becomes a transfer.
- **When a donor's wish for a worker is a restriction.** Where the accepted terms leave the use to the organization,
  the gift is (w) and nothing is released. Where they bind the use to a purpose, it is (r) and eligible costs release
  it.
- **Donee or agent.** A _donee_ has income. An _agent_ has a liability.
- **Deficits and refunds of support.** _Covered by General:_ a transfer (w). _Carried in the program Fund:_ its net
  assets (w) may be negative.
- **Restricted and spent in one period.** _Restricted, then released_ is the plan's default. _Unrestricted at once_
  saves lines, under the conditions of ASC 958-605-45-4A.
- **Assessments.** _No entry_, or a policy such as the one in Ref 10.6.
- **Discount rate for promises.** A higher rate gives a lower first value and more income later.
- **The wire's fee.** Counted as _management_, or in the _function of the grant_ it served.
- **A partial return.** It _lowers the grant expense_ if nothing more is owed, or _restores the payable_ if the
  commitment stands.
- **Work done through partners.** _A grant:_ expense once the promise is unconditional. _The organization's own
  program:_ money sent is an advance until costs are reported.
- **Advances to field staff and partners.** _One account for each holder_ or _one for each project,_ with the holder
  on the line.

The plan names two more rules for the entity's CPA to settle: due releases before a hard close (`GL-020`), and how
money in an open dispute is shown (`GL-052`).

## Ref 11. The native ledger: operations, close and reports

This chapter covers running Native books: bank and cards, bills and tax facts, the close, the statements, permissions,
and the proof after a restore. Ref 11.10 holds one small set of books in numbers. What a single posting looks like is
in Ref 10.

### Ref 11.1 Registers and bank statements

_Plan:_ §3.6(4.6), `GL-074`, `GL-076`, `GL-077`.

**Facts about Core.** Core has no tables for bank statements, vendors, bills or fiscal periods, and no CSV reader.
PostgREST returns at most 1,000 rows per request (`max_rows` in `supabase/config.toml`), so add up registers and
statements in SQL and not from a fetched list.

**Design: a register item.** A _register_ is one bank, processor, undeposited-funds, payout-transit or card account. A
_register item_ is all lines of one entry on that account, with the Fund shares beneath. A payout split over three
Funds then meets one bank line.

**Design: importing a statement.** OFX, QFX and live feeds are later work (`GL-004`), so here a statement is a CSV
file or typed in. One import holds the register, start and end date, opening and closing balance, the original file
with its SHA-256, the column mapping and the lines.

- _Signs._ A bank calls money in a credit. The four-column sample in _QuickBooks CSV format_ puts a payment under
  Credit. Save the direction in the mapping, and let the balance check confirm it.
- _Dates._ `03/04/2026` can be March or April. _Xero CSV import_ asks for the order and reuses the answer.
- _Repeated lines._ Two equal charges on one day can both be real. Identify a line by register, date, amount,
  description, bank reference and "the n-th such line in this file". An overlapping file with whole days then adds
  nothing twice.
- _Proof._ Opening balance plus lines equals closing balance. Where a file starts right after the last one, its
  opening balance also equals the last closing balance. A missing, doubled or reversed line fails here.

### Ref 11.2 Matching and reconciling

_Plan:_ §3.6(4.6), `GL-073` to `GL-077`, `BD-31`.

**Design: matches.** One to one, one to many, many to one, in part, net of a fee, or the two sides of a transfer. A
voided payment that never reached the bank is matched to its own reversal. A proposal stays a draft until a person
confirms it, or the source's exact reference or a confirmed rule decides it.

**Design: two kinds of difference.**

- A _timing item_ is in the books and not yet at the bank, such as an outstanding check. List it. Do not book it
  again.
- An _omitted item_ is at the bank and not in the books, such as a bank fee. Book it as a _typed new line_, an
  ordinary entry through the ordinary commands. A vendor payment, a vendor's return and a reimbursement go through
  their own subledger first and are then matched, because otherwise the control account would not tie.

_Example,_ from the books in Ref 11.10:

```text
Bank statement, closing balance         9,476.65
Less outstanding check for rent          −700.01
Adjusted bank balance                   8,776.64
Books before reconciling                8,788.64
Bank fee, booked as a typed new line      −12.00
Books after reconciling                 8,776.64
Unexplained difference                      0.00
```

**Design: protecting a finalized reconciliation.** Posting, statement edits and finalizing all lock the register's
row. A posting then reads the end date of the latest finalized statement. It is refused if it is dated on or before
that date. Reopening a reconciliation first locks its period `FOR SHARE`, so that no hard close slips in between.

A bank correction dated in March changes the finalized balances of April and May too. Those reconciliations are
reopened first, the latest first, and the plan allows that only while their periods are not hard closed. So the later
months are reopened as well.

### Ref 11.3 Vendors, bills and payments

_Plan:_ §3.6(4.5), `GL-073`, `GL-078`, `GL-113`.

**Design: dated facts instead of a status.** Bills, credits, payments, returns and voids are separate records that do
not change. What is open or paid is worked out from them as of a date, and the control account is added up to the same
date. June then still ties out the same way after a payment in July, which a stored open balance cannot do.

- _Repeated invoice._ Compare a normalized number (case, spaces and dashes removed) under a lock on the vendor's role.
- _Credit._ It reduces what is unpaid on the lines it belongs to, in the Fund of the purchase. What is left over is a
  receivable from the vendor.
- _Void and return._ A void reverses the stored shares and does not calculate them again. A return is its own dated
  event with its own bank line, because the first payment really left the bank.

_Example of a partial payment._ A bill has line A for 300.00 and line B for 600.00, in two Funds. The payer pays
400.00 and names 250.00 of it for line A. The other 150.00 is shared over the unpaid 50.00 and 600.00. The exact
shares are 11.538… and 138.461…. Both are cut to whole cents, and the last cent goes to the larger remainder: 11.54
and 138.46. Stored are 261.54 and 138.46. Unpaid are 38.46 and 461.54.

_The last cent._ Equal remainders go by a visible order, such as the line order. This gives the results that the
allocation test expects.

### Ref 11.4 Tax facts of a payment

_Plan:_ §3.6(4.5), §3.6(4.8), `GL-078`, `GL-080`, `GL-125`, `GL-126`.

**Design: what is fixed on the day of payment.** The recipient and the version of their tax profile, the form on file
with its date, the federal classification, the payment date, the gross amount by kind (services, rent, royalties,
medical, attorney, other, not reportable), the means of payment, the tax withheld by kind, the recorded decision, and
for a foreign payee the country and the place of the work. Gross is cash plus tax withheld. A later void, return or
repaid tax is its own dated row, so nothing is netted.

**Facts for the yearly export.**

- For payments made in 2026 the reporting floor for services and rents is $2,000, and it may be adjusted from 2027.
  Royalties stay at $10 and gross proceeds paid to an attorney at $600. After backup withholding a form is due
  whatever the amount (_IRS 1099 instructions_). So export every payment and leave the floor to the preparer.
- Card and network payments are reported by the settlement company on Form 1099-K (_26 CFR 1.6041-1_, _IRS 1099
  instructions_).

**Facts about backup withholding.**

- The rate is 24%, when a payee gives no taxpayer number or the IRS says that it is wrong (_IRS Topic 307_).
- For services, the law counts a payment only once the year's total reaches the reporting floor, or if a form was due
  or tax was withheld the year before (_26 USC 3406_). Show both figures next to the decision. The plan asks for a
  recorded decision whatever the amount.
- The payer sends the B-Notice within 15 business days of the IRS notice and starts withholding no later than 30
  business days after it. A second notice within three calendar years needs proof from the IRS or the Social Security
  Administration (_IRS Publication 1281_).
- Tax withheld in error can be refunded by the payer only before the year ends and before the Form 1099 is furnished
  (_26 CFR 31.6413(a)-3_).

_Example._ The entity decided to withhold on a posted bill of 2,500.00. The payment is _Dr accounts payable 2,500.00,
Cr bank 1,900.00, Cr withheld tax payable 600.00_. The bill is settled in full, and the gross for the export is
2,500.00. The later deposit is _Dr withheld tax payable 600.00, Cr bank 600.00_.

**Facts about foreign payees.**

- U.S.-source income of a foreign person is subject to 30% withholding unless valid documentation allows less (_IRS
  W-8 instructions_). The source of pay for services is where the work is done. If that is unknown when paying, it
  counts as U.S. source (_IRS Publication 515_).
- A Form W-8 generally ends on the last day of the third calendar year after signing. _Example:_ signed May 14, 2026,
  it lasts through December 31, 2029. A change in circumstances ends it earlier, and some last indefinitely (_IRS W-8
  instructions_).
- Excess tax withheld from a foreign payee has its own deadlines (_26 CFR 1.1461-2_), so keep it apart from backup
  withholding.
- _Accounts abroad._ The record holds the name on the account, its number, the bank's name and address, the type and
  the highest value in the year (_31 CFR 1010.420_). The IRS counts the five years from the due date of that year's
  report (_IRS FBAR manual_).

### Ref 11.5 Organization cards

_Plan:_ §3.6(4.5), `GL-079`.

**Fact about Core.** `ADR-0103` accepts card activity only as machine-readable CSV with masked card data.

**Design: two halves that do not wait for each other.** The statement line posts _Dr card clearing, Cr card liability_
in a holding Fund chosen for the card. The approved expense posts _Dr expense, Cr card liability_ in its own Fund, and
_Dr card liability, Cr card clearing_ in the holding Fund. Either can come first with the same totals. Each balances
in every Fund. Paying the issuer is booked once, from the bank payment.

Join the halves by the issuer's reference. _Example:_ one person's charge of 84.20 has no expense yet, and neither has
another person's unrelated refund of 84.20. Clearing shows 0.00, yet two items are open. So test first that no item is
open, and then the balance.

An open item ends as an approved expense, an estimate that reverses on the first day of the next period, a prepaid
cost or a certified receivable. A charge that may be pay is a question for payroll and the CPA (_26 CFR 1.62-2_).
Accrue charges after the last statement one by one, so that each meets its line on the next one.

### Ref 11.6 Grants paid out, shared costs, assets and budget

_Plan:_ §3.6(4.5), `GL-061`, `GL-082`, `GL-084`.

**Grants paid out.** An unconditional promise, once communicated: _Dr grant expense, Cr grants payable_. Cash paid
while a condition is open: _Dr recoverable advance, Cr bank_. When it is met or waived: _Dr grant expense, Cr
recoverable advance_.

**Shared costs.** Work out the target for the whole pool of a period, per Fund, account and rule. Subtract what
earlier runs posted and post only the rest. _Example:_ rent of 700.01, shared 50%, 30% and 20%, and then a credit of
0.02.

```text
             First run   Target after credit   Second run posts
Program         350.01                349.99              −0.02
Management      210.00                210.00               0.00
Fundraising     140.00                140.00               0.00
Total           700.01                699.99              −0.02
```

A run locks the period's row and then the pool, reads the posted total after the locks, and finds nothing left if
another run was faster. Correct a wrong run with a new run and not a reversal, because the next run would post the
reversed amount again. The notes describe how costs were allocated (_ASU 2016-14_), so keep a plain description with
the rule.

**The asset list.** It helps to show the list's cost beside the balance of the equipment account, with the difference.
Depreciation is a journal entry. **The budget.** A comparison names the budget version it used.

### Ref 11.7 Closing a period

_Plan:_ §3.6(4.6), `GL-017` to `GL-020`, `BD-31`, `BK-31`, `VAL-16a`.

This design takes no lock in Giving. It counts what is committed at one moment, and everything later is found as a
late fact.

**Locks.** Every poster locks the row of its period with `FOR SHARE` until it commits, and reads the state after it
has the lock. A close with `FOR UPDATE` waits for running posters, and later posters wait for the close (_PostgreSQL
locking_).

**The close of period P:**

1. Refuse any isolation level other than `READ COMMITTED`. There every statement sees what was committed before it
   started. `REPEATABLE READ` keeps the view of its first query (_PostgreSQL isolation_).
2. Lock the rows of all earlier periods `FOR SHARE`, oldest first, then the row of P `FOR UPDATE`. Read the states
   again.
3. Run _one_ SQL statement that returns everything missing, so that all checks share one view. It covers the facts
   below and every condition in §3.6(4.6).
4. If anything is returned, roll back and show each item with its reason.
5. Otherwise write the close record and its audit record, set the state, and commit the event for the outside journal
   with them.

```sql
-- facts without an answer
select f.source_kind, f.source_id, f.economic_date
from gl_source_facts f
where f.legal_entity_id = $1 and f.economic_date <= $2
  and not exists (
    select 1 from gl_fact_dispositions d
    where d.legal_entity_id = f.legal_entity_id
      and d.book_id = $3  -- the book being closed
      and d.source_kind = f.source_kind and d.source_id = f.source_id
      and ((d.kind = 'posted' and d.entry_date <= $2)
        or d.kind in ('named_later_period', 'excluded_on_evidence')));
```

- _`gl_source_facts`_ is a view of each owner's own tables. It leaves out what the opening or the former books already
  hold (§3.6(3)). A list of releases would miss a gift that has no release yet.
- The close of the period that a fact was moved to checks that it was posted.
- Mark a function that reads after taking a lock `VOLATILE`. A `STABLE` one keeps the view of the calling query, from
  before the wait (_PostgreSQL volatility_).
- Store an attestation with a digest of the facts it was given on. A different digest means that it is out of date.

**What the close record can hold** (_`gl_period_closes`_): the number of this close, its entries' ids with one digest,
every moved or excluded fact with its evidence, the versions of chart, calendar, policies and mappings, the exact
reconciliations, attestations and accepted exceptions, releases left out with the reason, who prepared and who
accepted, and the trial balance by account, Fund and class.

**Which closes are out of date.** Closes and reopenings take a number from one sequence _after_ they hold their locks.
A close is out of date if this period or an earlier one was reopened with a higher number. Work this out when reading.

**Races and how they end:**

- _A posting has the lock first._ The close waits and then counts the entry.
- _The close has the lock first._ The posting waits, reads the new state and is refused.
- _A gift commits before the check starts._ The close refuses until the gift has an answer. After the start, the
  period closes and the gift is a late fact.
- _A close of May against a reopening of March._ Both want the row of March. The second sees the first.

One lock order for all commands avoids deadlocks (Ref 10.2).

### Ref 11.8 Late facts, reopening and year end

_Plan:_ §3.6(4.6), §3.6(4.7), `GL-019`, `GL-021` to `GL-023`, `BK-31`, `BK-32`.

**Finding late facts.** Run the query of Ref 11.7 for every hard-closed period, on a schedule and again before a
statement is issued. It does not depend on commit order. Each hit becomes an open item with its true date, the date it
was found and, once settled, the date it was booked.

**Reopening period P.** Lock P and every later period `FOR UPDATE`, oldest first. Check the person's authority and
record the reason. Set P to soft-closed, or fully open if they may do that. The later periods stay hard closed and
refuse postings, but their closes are now out of date.

**Closing again.** The close command also accepts a hard-closed period whose close is out of date. It runs every check
again and writes a new close record beside the old one.

**Year end.** Income and expense start the next year at zero because reports add them up from the year's first day.
Opening net assets are last year's closing figure per class, restriction and Fund.

### Ref 11.9 What the statements are made of

_Plan:_ §3.6(4.8), `GL-110` to `GL-113`.

Each report line names account roles and line attributes. An account without a place stops the statement instead of
falling into "other".

- **Financial Position.** Balances by role at the date, with net assets in two classes (_ASU 2016-14_). Cash that a
  donor limited to long-term use is not shown together with cash for current use (_ASC 958-210_).
- **Activities.** Revenue, releases and expenses of the period, in a column per class.
- **Functional Expenses.** Every operating expense by account and function. Cost of goods sold and direct benefits to
  donors are included by their nature. Losses, and investment costs netted against return, are not (_ASU 2016-14_).
- **Cash Flows.** The change in net assets, then the change of each other account by its category. A gift limited to
  long-lived assets or endowment is Financing (_ASC 230_). Read this from the terms on the revenue line, or on the
  receivable for a promise. Show it gross, with the processor's fee in Operating. It explains the change in all cash,
  restricted cash included (_ASU 2016-18_).
- **Liquidity.** Financial assets at the date, less what cannot be spent within a year (_ASU 2016-14_).

_Why the indirect method checks itself._ All balances add up to zero, so the change in cash is the opposite of the
change in everything else. If every other account has exactly one category, the statement ties.

### Ref 11.10 One small set of books

_Plan:_ §3.6(4.8), `GL-110` to `GL-113`.

_Example._ A made-up entity, one year put into a few entries. Its sample policy lets General bear processor fees and
calls them fundraising. A real entity's CPA settles which Fund bears them. _Free_ means without donor restrictions and
_Restr._ means with them.

```text
 1 Opening          Dr bank            Cr net assets        General 5,000.00 Free, Water 1,200.00 Restr.
 2 Gifts            Dr processor       Cr contributions     General 3,150.00 Free, Water 2,400.00 Restr.,
                                                            Equipment 4,000.00 Restr.
   Their fees       Dr fee expense     Cr processor         General 161.35 fundraising
 3 Payout           Dr bank            Cr processor         General 2,988.65, Water 2,400.00, Equipment 4,000.00
 4 Bill             Dr supplies        Cr accounts payable  Water 1,850.00 program
   Release          Dr released Restr. Cr released Free     Water 1,850.00
 5 Part payment     Dr accounts pay.   Cr bank              Water 1,000.00
 6 Equipment        Dr equipment       Cr bank              Equipment 3,600.00, placed in service
   Release          Dr released Restr. Cr released Free     Equipment 3,600.00
 7 Depreciation     Dr depreciation    Cr accumulated depr. Equipment 300.00 program
 8 Payroll          Dr wages           Cr bank              General 900.00 program + 600.00 management
 9 Rent             Dr rent            Cr bank              General 700.01, shared as in Ref 11.6 (first run)
10 Last gift        Dr processor       Cr contributions     General 300.00 Free
   Its fee          Dr fee expense     Cr processor         General 9.00 fundraising
11 Accrued wages    Dr wages           Cr accrued wages     General 240.00 management
12 Bank fee         Dr bank fees       Cr bank              General 12.00 management
```

The payout is one bank line of 9,388.65, shown without its step in transit. The trial balance is 17,440.00 on each
side.

```text
ACTIVITIES                         Free       Restr.        Total
Contributions                  3,450.00     6,400.00     9,850.00
Released from restriction      5,450.00    −5,450.00         0.00
Expenses                      −4,772.36         0.00    −4,772.36
Change in net assets           4,127.64       950.00     5,077.64
Net assets, start              5,000.00     1,200.00     6,200.00
Net assets, end                9,127.64     2,150.00    11,277.64

FUNCTIONAL EXPENSES    Program   Management  Fundraising        Total
Supplies              1,850.00         0.00         0.00     1,850.00
Wages                   900.00       840.00         0.00     1,740.00
Rent                    350.01       210.00       140.00       700.01
Depreciation            300.00         0.00         0.00       300.00
Fees                      0.00        12.00       170.35       182.35
Total                 3,400.01     1,062.00       310.35     4,772.36

FINANCIAL POSITION                           CASH FLOWS
Cash for current use           8,667.64      Change in net assets           5,077.64
Cash limited to equipment        400.00      Depreciation                     300.00
Equipment less depreciation    3,300.00      Accounts payable, increase       850.00
Total assets                  12,367.64      Accrued wages, increase          240.00
Accounts payable                 850.00      Equipment gift, to Financing  −4,000.00
Accrued wages                    240.00      Operating                      2,467.64
Net assets, Free               9,127.64      Investing: equipment          −3,600.00
Net assets, Restr.             2,150.00      Financing: equipment gift      4,000.00
Liabilities and net assets    12,367.64      Change in cash                 2,867.64
                                             Cash, start                    6,200.00
                                             Cash, end                      9,067.64

NET ASSETS BY FUND    Start   Added Restr.   Released   Free activity   End Free   End Restr.
General            5,000.00           0.00       0.00          827.64   5,827.64         0.00
Water              1,200.00       2,400.00  −1,850.00            0.00       0.00     1,750.00
Equipment              0.00       4,000.00  −3,600.00        3,300.00   3,300.00       400.00
Total              6,200.00       6,400.00  −5,450.00        4,127.64   9,127.64     2,150.00
```

_Cash._ Of the 9,067.64, 8,776.64 is at the bank and 291.00 at the processor.

_Liquidity._ Financial assets of 9,067.64, less 2,150.00 limited by donors, are 6,917.64.

### Ref 11.11 Issuing, reproducing and restating

_Plan:_ §3.6(4.8), `GL-114` to `GL-118`, `BK-32`, `VAL-16c`.

**Design: issuing in four steps.**

1. _Fix the inputs._ Store entity, periods, the numbers of the closes used, basis, the date through which later events
   were considered, rounding, layout and code version, and the attestation on foreign items.
2. _Compute and render._ Store the figures as canonical JSON with a SHA-256, render the PDF from them, and store its
   bytes and their SHA-256 in a private bucket. _RFC 8785_ advises strings for numbers beyond double precision. Core
   has a serializer in `packages/api/src/document-cutover/canonical.ts`.
3. _Accept._ The accepting person (§3.6(4.9)) sees that file and accepts its hash. Until step 4, Core calls it a
   working report.
4. _Commit._ Lock the periods `FOR SHARE`. Check again that every close is up to date and that no late fact or cost
   pool is open. Write _`gl_issued_financial_statements`_, the audit record and the event for the journal together.
   Until the journal has it, Core says that the permanent record is pending (§3.5(3)).

**Reproducing.** Two proofs answer two questions. The original file comes back byte for byte because its bytes were
stored. The figures are computed again from the closes, with the account names and layout of that time, and their hash
is compared. Rendering the PDF again proves little, because a renderer can write dates and ids into the file.

**Restating.** Reopen, correct in the period of the error, close again in order, and issue a new statement that names
the one it replaces and says _as restated_. The first one stays, with its file.

**The board package** uses the same figures with a budget version and adopted notes. Give it its own type, so that no
list shows it as an issued statement.

### Ref 11.12 Permissions, second persons and agents

_Plan:_ §3.6(4.9), §3.4(5), `GL-135` to `GL-147`, `GL-153`, `GL-154`, `SR-16`, `FD-ACCT-02`.

**Facts about Core.** `packages/auth/capabilities/registry.ts` has no accounting capabilities.
`public.mission_control_tasks` has no Legal Entity column, so a finance task there could show other staff that the
books exist. One way is a separate list, filtered by entity permission.

**Design: reads.** Check the permission before looking anything up, and give the same answer for "no such books" and
"not yours". Totals, searches and errors follow the same rule.

**Design: second persons as data.** Each step stores who did it. For an agent this is its sponsor. _Writer_ means
everyone who changed an amount, account, Fund or payee. Such a change removes earlier approvals. One function then
says whether the person who took the first step may take the second as well:

```ts
function mayDoBoth(p: Pair, x: Facts): boolean {
  if (p.neverRelaxed(x)) return false; // the cases the plan never relaxes
  if (!x.smallTeamAdopted || x.reviewOverdue) return false;
  if (p.group === "b") return true;
  return x.amountMinor <= x.highRiskMinor; // group (a)
}
```

The reviewer's signed approval of a vendor's new bank or tax details counts as the second person for that change only
(§3.6(4.9)). Every other case is still tested. The approval carries a hash of exactly that change, and the payment
uses it up in the same transaction.

It helps to mark logins without a linked person in the list of finance permissions (`SR-16`).

**Design: an agent's draft.** Each field stores its value and its origin: the place in the source, a rule with its
version, or a judgment. Confirming a judgment stores the field, the value and the person. If the value changes, the
confirmation is gone. A prepared posting, close or statement is a frozen request with a hash. A person approves that
hash, and everything is checked again when it runs.

_An explanation_ is text with places for figures, such as _`{{fig:3}}`_. The model cites a report line, and the server
fills in the number.

### Ref 11.13 Proving restored books whole

_Plan:_ §3.6(4.9), `GL-155` to `GL-164`, `GL-181`, `BK-33`, `VAL-16f`.

Ref 7 describes the journal and the restore.

**Fact.** An ordinary trigger does not fire while `session_replication_role` is `replica`. One set to `ENABLE ALWAYS`
does. Plain `ENABLE TRIGGER` makes it an ordinary one again (_PostgreSQL ALTER TABLE_). So compare `tgenabled` in
`pg_trigger` with the expected value after a load.

**Design: the check for one entity:**

1. Compute the digest of every entry again from its header and lines, and count the lines. This finds a missing line
   and an altered memo even where debits equal credits.
2. Test the balance per entry and Fund, and every subledger against its control account.
3. Compare what exists only in the books with what the outside journal holds, in both directions, and look for gaps in
   its order. That covers manual entries, closes, reopenings, statements, openings, and changes of books and of
   writer. Compare every other entry with its source.
4. Compare stored statement files, those from the bank included, with their hashes.
5. Work out each period's state from its events and compare it with the stored one.
6. Set the counter for entry numbers so far above the highest number in the database and the journal that none can
   repeat.
7. Try a posting into a closed period and a change to a posted entry, in a transaction that is rolled back. Both fail
   in sound books.

Any difference, half-finished work in an open period included, keeps that entity's Native accounting waiting, with a
list for Finance. In shadow books it stops only the rehearsal.

### Ref 11.14 Layers of tests

_Plan:_ §3.6(4.9), `GL-167` to `GL-180`, `VAL-16a` to `VAL-16f`.

- _Database._ Write bad rows with the most powerful role that the application has. Remove each rule once and see its
  test fail.
- _Properties._ With random amounts and orders, parts add up to the whole, repeated allocation runs end the same, and
  a void restores every line.
- _Races._ Two connections with a stop between taking the lock and committing, each pair in both orders.
- _Dates._ Tie out June in June and again after a July payment. Try December 31.
- _Without books._ Plant one read of a ledger table, and see the everyday journeys catch it when they run without
  ledger privileges (`GL-178`).

### Ref 11.15 Exports, and where Core stops

_Plan:_ §3.6(4.1), §3.6(4.8), `GL-119` to `GL-126`, `GL-151`, `GL-152`.

**Fact about Core.** `csvSafeCell` in `packages/lib/csv.ts` puts a quote mark before a value that starts with a minus
sign, so −0.02 reaches a spreadsheet as text. Separate debit and credit columns with positive amounts avoid this. A
JSON file with the same rows helps too.

**Design: the same result each time.** An auditor's export names the closes it was made from. Sort by a stable key,
and list each file with its row count, totals and SHA-256.

**The yearly vendor export** has one row per payment or later event, with the facts of Ref 11.4. Card payments stand
in their own section.

**Where Core stops.** It supplies facts, and people outside Core prepare and file. The workpapers for tax forms and
the schedule of federal awards are later work (`GL-004`).

## Ref 12. The missionary workspace, mail and onboarding

How Core decides today whether a message may go out, and designs for newsletters, signup, self-import, resources and
gift figures. Replies to Support are in Ref 6, and agents in Ref 4.

### Ref 12.1 Consent in Core today

_Plan:_ §3.7(1), `ADR-0220`, `VAL-18c`.

- `evaluateEmailConsentRecord` in `packages/api/src/email/consent.ts` decides. It fails when it cannot read the facts,
  and it treats an unknown type of message as marketing.
- These stop every message: `do_not_contact` on a donor, and a suppression of type `bounce`, `spam` or `manual`.
  `do_not_email` on a donor and a suppression of type `unsubscribe` stop marketing only.
- `packages/api/src/email/gateway-core.ts` writes `"transactional"` in four places: the consent question, the record
  of a refusal, the record of a delivery and the answer for an unusable address.
  `packages/api/src/identity/auth-mail-store.ts` does the same in its own question. The SQL that opens a delivery
  falls back to `transactional` when it gets no type.
- `deliverMail` asks for consent on the server and then hands the answer to `mail_delivery_open_anchored`. A
  withdrawal that commits between the two is not seen.
- `public.email_suppressions` allows one row for each tenant, address and suppression type. The consent check does not
  read `group_id`. An `unsubscribe` row therefore stops all marketing to the address and cannot stand for one list.

### Ref 12.2 One decision for each message

_Plan:_ §3.7(1), `BD-13`, `VAL-18c`.

**The type.** Keep one table from purpose to type, for example `receipt` to transactional and a newsletter issue to
marketing. Callers pass the purpose, and the gateway looks the type up once. The consent check, the refusal, the
delivery and the stored record all use that value. A purpose that is missing from the table is refused.

**The moment.** Do the last check in the transaction that claims the send, just before the call to the provider:

1. Lock one row that stands for the address, made if it is missing, and the row of the list.
2. Check consent and suppression.
3. Record the claim with the facts that were read, or record the refusal.

A withdrawal takes the same locks before it writes, so one of them is first.

- _The withdrawal comes first._ The send is refused.
- _The claim comes first._ The message may go out, and its record keeps its true outcome.
- _The answer from the provider is lost, and the person then withdraws._ A retry is a new moment, so it is refused.
  The first attempt stays recorded as unknown until the provider reports.

**Lists.** Give each list its own row for each address, with its state and the date of each change. A withdrawal
changes that list alone, at every address that Core knows to be the same person's. An old signup that is replayed does
not undo it, because only a new action by the person does (§3.7(1)). One-click unsubscribe under RFC 8058 arrives as a
`POST` without cookies, so the link itself has to identify the recipient and the list.

### Ref 12.3 Every donor at an address

_Plan:_ §3.7(1), `WP5`.

- With `everyDonorAtAddress`, `loadEveryDonorAtAddress` collects the donors whose `email_normalized` matches and the
  donors of every login at that address, which it finds through `login_ids_at_address`. One donor's refusal is enough.
- Without it, and without a donor id, the check reads a single donor row with that address. Two callers set it today:
  the gateway for a `typed` recipient, and the mail that invites someone.
- To make it the rule, remove the option and choose by the recipient. No donor id means every donor at the address.

_Example._ A couple are two donors and share one address. One has `do_not_email`. A newsletter to the bare address
reads one row and may pick the other donor. With every donor checked, it is refused. A receipt to that address still
goes out, because it is transactional.

### Ref 12.4 A newsletter from draft to outcome

_Plan:_ Stage `1B`, `PR 1B-N1`, `BD-13`, `AG-06`, `BA-08`.

1. **Prepare.** The issue has a fixed text version and a list of recipients, each with the reason they are on it.
2. **Confirm.** The missionary sees the text, the number of recipients and the time. The confirmation names that
   version and that list. If the text changes or somebody is added, the missionary confirms again. An issue that an
   agent prepared waits here too (`AG-06`, §3.4(6)).
3. **Send.** Each recipient is one message with its own check, as in Ref 12.2. Somebody who joins after the
   confirmation gets the next issue.
4. **Report.** Show sent, refused, failed and unknown as separate numbers. Repair sends again only where the failure
   is certain and the address still works. An unknown one waits for the provider's report.

_Example._ An issue is confirmed for 120 people. Three withdraw before their turn, two addresses bounce and one answer
is lost. The report says 114 sent, 3 refused, 2 bounced and 1 unknown.

### Ref 12.5 Public signup

_Plan:_ §3.7(1), Stage `1B`, `REQ28-M04`, `REQ28-M05`.

- The server takes the organization and the newsletter from the verified site and its published page. It ignores such
  values in the form.
- A guest always reads the same answer, whether the address is new, already on the list or suppressed. Otherwise the
  form tells strangers who subscribes.
- The confirmation mail holds a random secret, and Core stores only its hash. Spam filters fetch links by themselves
  (RFC 8058), so opening the link only shows a page, and a button on it confirms.
- Confirming twice gives one subscription. An old confirmation used after a withdrawal does not bring the subscription
  back.
- _Signed in with a verified address._ Read the login's current address and its verified state from the identity
  record in the same transaction that adds the subscription. A token can still hold an older address.

### Ref 12.6 Contacts from a file

_Plan:_ Stage `1B`, `BD-01`, `REQ28-R19`–`REQ28-R22`.

- **Preview, then import.** The preview names the file by its hash and stores the mapping of its columns. The import
  runs only for that pair. A row that the preview marked as unclear waits.
- **Repeats.** Give each imported row a key from the workspace, the source and the row's id there. If the file has no
  ids, the hash of the file and the row number recognise the same file again. A changed file without ids goes to a
  person to compare. A name or an address alone does not prove one person.
- **A possible match** is shown to the missionary only if they may already see that contact. Otherwise the hint would
  reveal it.
- **Consent.** A column that says "subscribed" gives no permission to send. A column that says "do not contact" is
  kept as a restriction, and a row whose restriction cannot be stored is not imported.
- **A file with 200 rows** ends in numbers that add up, for example 180 new, 12 already there and 8 left for a
  decision.

### Ref 12.7 Resources and audiences

_Plan:_ Stage `1B`.

- Store the audiences as rows of the publication. A reader needs one membership that matches one named audience. Do
  not add up the rights of several roles.
- The published version points to one exact file version. A new upload under the same name changes nothing until
  somebody publishes it.
- A file is in use while any published version points to it. The disposal check and the publishing command lock the
  file's row, so one of them sees the other.

### Ref 12.8 A first monthly gift with incomplete history

_Plan:_ Stage `1B`, `WP8b`, `WP12`.

- `buildNeedsYou` in `packages/missionary/components/home/home-model.ts` calls a recurring gift the first one if its
  list holds no older recurring gift from that partner. Part of that list comes from `missionary_own_legacy_gifts`,
  which the snapshot reads with a limit of 250 rows. Nothing tells the page that rows were cut off.
- One way to fix it is to let the reader return the start of the period it knows completely, and whether that reaches
  the partner's beginning. Without that proof, the first monthly amount reads `Unavailable`. The gift itself can still
  be thanked.
- `missionary_posted_effective_lines` reads as the signed-in missionary. `posted_gift_effective_lines_for_tenant` is
  the reader that sees the whole tenant.

_Example._ A ministry has 60 monthly partners in that list, so 250 rows reach back a little over four months. A
partner gave $50.00 a month until June, paused, and starts again on 10 December. The rows from June are cut off, and
the page wrongly says "first monthly gift of $50.00".

### Ref 12.9 What onboarding rests on

_Plan:_ §3.7(3), `UC17`, `AG-10`, `WP13`.

- **Totals.** Compare counts and sums for each kind of record, each currency and each year, not one grand total.
- **Guardrails.** Store who confirmed which version and when. A changed guardrail is a new version with its own
  confirmation.
- **The stop test.** Let an agent prepare a request under a guardrail, change the guardrail, and see the request
  expire (`AG-10`, §3.4(6)). Do the same with a retired one.
- **Availability.** A field for "away until" is enough.

## Ref 13. Leaving, hosting and billing

This chapter shows what an archive could look like, what Stripe does when an account is disconnected and how to order
the steps around that. It also covers changing agents, running Core outside Asym, and metering. Recovering one
organization is in Ref 7.9.

### Ref 13.1 The archive

_Plan:_ §6 Stage `2B-3`, `E1-archive`, `BK-40`, `BA-17`, `ADR-0038`.

_Worked design._ The archive has one folder for each kind of record, with the same rows as CSV and as JSON, a schema
file, the original files and one manifest.

```json
{
  "org": "6f0c…",
  "cutoff": "2027-05-31T23:59:59Z",
  "schema": "2027-05",
  "tables": [
    {
      "name": "gifts",
      "rows": 18204,
      "sha256": "…",
      "totals": { "USD": "1204311.50" }
    }
  ],
  "files": [
    { "id": "a1…", "path": "receipts/a1.pdf", "bytes": 48211, "sha256": "…" },
    { "id": "b7…", "status": "missing" }
  ],
  "restricted": "This archive never says whether restricted records exist.",
  "books": "Not included."
}
```

- **Control totals** come from the live tables in one `REPEATABLE READ` snapshot. A separate reader then adds up the
  finished CSV. The archive is ready only when both agree.
- **Money** is text with a fixed number of decimals, because a spreadsheet or a JSON reader may round a number.
- **The restricted line** is a constant in the code. It is the same for an organization that never used care, so it
  reveals nothing.
- **A missing file** is counted, so the number of entries still equals the number of ordinary file rows in Core.
- **Fetching.** Members are refused in a closed workspace, so the download checks the one named recipient and not a
  membership. Fresh proof opens a link that works for a short time.

### Ref 13.2 What Stripe does when an account is disconnected

_Plan:_ `E5`, `ADR-0234`, `BD-21`, `TS-06`.

_Facts._

- Subscriptions are not cancelled by a disconnection. With direct charges they go on collecting on the organization's
  account (_Stripe Connect subscriptions_). Afterwards Core has no access and cannot stop them.
- A platform disconnects an account with Remove account in its Dashboard, or with `POST
  https://connect.stripe.com/oauth/deauthorize`. Both have the same effect. The account goes on working as a normal
  Stripe account. The platform's controls over it are reset for good, even if it connects again (_Stripe platform
  controls_).
- The API call takes the platform's `client_id` and the account id, and a key of the same mode. Stripe says that the
  account must be connected to that application (_Stripe OAuth reference_). Core connects accounts through Account
  Links and not through OAuth. So try the call on the throwaway test account of `TS-06`.
- While the platform has these controls, the holder of the account cannot cut the connection from their own side. They
  have to ask the platform (_Stripe support on platform controls_).
- Stripe reports a disconnection as `account.application.deauthorized` (_Stripe Connect webhooks_). Nothing in Core's
  code handles that event today. `ADR-0235` describes the disconnected state.

### Ref 13.3 Disconnecting in a safe order

_Plan:_ §6 Stage `2B-3`, `E5`, `BD-21`, `BA-17`, `ADR-0015`.

_Worked design._ One row for each connected account holds the state of the exit. Each step stores its evidence, and
repeating a step is harmless.

| State             | What moves it on                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------- |
| _`stopping`_      | New checkouts are refused. Every monthly gift gets a stop                                               |
| _`confirming`_    | None of Core's subscriptions at Stripe still collects, and none of their open invoices is left to retry |
| _`settling`_      | Each open refund and dispute is finished or has a named person who takes it over                        |
| _`reconciling`_   | Transactions and payouts match Core up to the stated date                                               |
| _`ready`_         | Staff see the summary and what cannot be undone. Fresh proof is needed                                  |
| _`disconnecting`_ | Core has recorded that it is about to call Stripe                                                       |
| _`disconnected`_  | Stripe confirmed, or Core finds that it has lost access                                                 |

- **A crash before the call** leaves _`ready`_. The workspace is active, staff still have access, and they resume with
  fresh proof.
- **A crash during the call** leaves _`disconnecting`_. Core reads the account with its own key. If the read still
  works, staff can try again with fresh proof. If Stripe refuses access, the disconnection is recorded.
- **Something new appears** after _`confirming`_, such as a late checkout. Core reads the list once more just before
  the call, and the exit goes back to _`stopping`_ if it is not clean.
- **Several Legal Entities** can each have an account. Each has its own row, and the workspace stays active until the
  last one is done.

### Ref 13.4 Leaving out of order

_Plan:_ §6 Stage `2B-3`, `BA-17`, `BK-42`, `ADR-0015`.

**Workspace closed first.** _Fact._ `private.require_settled_recurring_gifts()` already refuses to close an
organization while a monthly gift runs, a stop is unconfirmed or an invoice is open. What can still be unfinished is
the disconnection and the accounting exit. One way is to write both into the closing record as open items, so that the
closing page, the archive and the operator show the same list. The webhooks go on storing what Stripe reports, because
they do not depend on a signed-in member.

**Connection lost first.** An `account.application.deauthorized` event, or a call refused for lack of access, puts the
binding into its disconnected state. Stops that Stripe had not confirmed stay pending. The page for staff can list
them with their Stripe ids, so that someone can cancel them in the organization's own Stripe Dashboard. A person then
records what they saw there. Core shows that as their statement, not as Stripe's.

### Ref 13.5 Changing agents

_Plan:_ `E2`, §3.4(5), `VAL-12`.

_Worked design._ End the first grant, which also ends its queued work (Ref 4). An action that was already sent to
Stripe finishes under its own record. Then the second agent goes through the ordinary OAuth consent and gets its own
client, grant and limits. The Stripe connection belongs to the organization and to no agent, so nothing changes at
Stripe. A good test checks that the second agent can neither see nor use a request that the first had prepared.

### Ref 13.6 Running Core yourself

_Plan:_ `E4`, §8.1, §3.5(3), `R4`, `VAL-00B`, `BD-06`, `PQ-11`.

- **Install and upgrade.** A test from nothing and a test on a filled copy find different faults. Compare the two
  schemas at the end. They should be equal.
- **Journal.** Ref 7.4 lists what storage products do. An operator who runs the storage on the same machine as the
  database loses both together, so another machine or provider helps.
- **Restores.** Their own backup tool decides how a restore looks to PostgreSQL. Ref 7.6 says what that changes.
- **Notices.** _Fact._ `THIRD_PARTY_NOTICES.md` in Core is written by hand. One way to match the exact code is to
  generate the list from `bun.lock` and the copied source files at build time, and to fail the build when a component
  has no known licence.
- **Source offer.** _Fact._ Section 13 of the AGPL says that a modified version must prominently offer everyone who
  uses it over a network the source of that version (_GNU AGPL_). A link in the footer to the exact commit is a common
  way.

### Ref 13.7 Metering and billing the organizations that Asym serves

_Plan:_ §6 Stage `2B-4a`, `ADR-0244`, `ADR-0245`, `FD-SCOPE-02`.

_Facts_ about Stripe's usage billing (_Stripe meter events_). An `identifier` prevents duplicates only within a
rolling period of at least 24 hours. A timestamp can lie up to 35 days in the past. Events are processed later and not
at once.

_Worked design._

1. The action that creates usage also adds a row to _`billing_usage_events`_, in the same transaction. A unique key
   over organization, meter and source id stops a duplicate for good, where Stripe's own check lasts about a day.
2. A worker sends each row with the row's id as `identifier` and stores the result.
3. If the answer is lost, it sends again within the 24 hours. After that it first compares the period's total at
   Stripe with the rows.
4. Before an invoice is final, Core compares every line with its rows. _Example:_ A has two units and B has three. One
   of A's units arrives twice, the unique key refuses the second, and the lines say 2 and 3.

**Seats.** A seat is a state and not an event. Recording a daily count for each organization makes an invoice easy to
explain.

**Two separate Stripe roles.** An organization is a customer on Asym's own account here. On its own connected account
it is the merchant. Separate tables, keys and webhook endpoints keep the two from meeting.

**Read-only.** _Worked design._ A field of its own, such as _`billing_state`_ with _current_, _grace_ and _read_only_,
leaves `tenants.status` at `active`. The check sits where changes by staff and by their agents enter. Donors'
commands, payment webhooks, receipts, exports, closing Native books for an orderly exit and the steps for leaving do
not pass it, and neither does stopping an agent or ending someone's access.

## Ref 14. Testing aids

This chapter helps you set up the stand-ins of §1A.5 and test races, leaks and answers that have to look the same. It
also lists what the fourteen local proofs showed. The scenarios and pass marks are in the acceptance tests and §8.2.

### Ref 14.1 The stand-ins, one by one

_Plan:_ §1A.5, `TS-01` to `TS-12`.

§6, _Build Acceptance_, says which databases a stand-in refuses. `scripts/lib/environment-marker.mjs` already reads
the `disposable` marker.

- **`TS-01` Write-once storage.**
  - Run SeaweedFS in a container. Object Lock needs versioning, and SeaweedFS can switch it on only when a bucket is
    created (SeaweedFS Object Lock).
  - Send the same key from several clients at once, each with other content and the header `If-None-Match: *`. On
    Amazon S3 the first write to finish wins and later ones get 412 (S3 conditional writes). Read the object back and
    count the versions of the key. Repeat this on each storage product, because servers differ.
  - _Does not show:_ Compliance mode, or how durable the launch storage is.
- **`TS-02` Keys.**
  - Let one server-only module read keys. A test helper makes them for each run with a recognisable prefix.
  - Search the dump, the logs and the built browser files for it (Ref 14.3). Change one stored byte and see that
    opening fails. Rotate, then open an older record.
- **`TS-03` Tokens and agent clients.**
  - Turn on `[auth.oauth_server]` in the local `supabase/config.toml` and restart the stack. Dynamic registration is a
    separate setting (Supabase OAuth server). Let the scripted client start from the discovery document and use PKCE.
  - Supabase documents that these tokens carry the role `authenticated` (Supabase OAuth tokens). For an agent's own
    role see Ref 4.
  - _Does not show:_ what the hosted platform accepts.
- **`TS-04` Background workers.**
  - `cms_owner` and `cms_runtime` show a login with `NOINHERIT` and a connection limit. Connect as the worker and try
    to read a table that is not its business.
  - Supabase's daily backups do not store passwords of custom roles, so they need a reset after such a restore
    (Supabase backups).
- **`TS-05` Restores.**
  - `scripts/verify/backup-restore-proof.mjs` copies three sample rows and runs no Core migration.
  - For a point in time, archive the WAL and take a base backup. Write a row, note the time, write another row and
    stop the container hard. Recover to the noted time (PostgreSQL recovery). Only the first row is there.
  - Then make it harder. Remove one archived WAL file. Clear the workers' passwords. Leave some stored files out,
    because a database backup does not hold them (Supabase backups). Keep the outside journal running, because it does
    not go back in time (Ref 7).
- **`TS-06` Payments.**
  - `stripe listen` forwards test events to a local address (Stripe webhooks). Some test cards lead to a dispute
    (Stripe testing). A test clock moves at most two billing intervals at a time (Stripe test clocks).
  - `bun run proof:giving:stripe-test` uses real test accounts. `tests/fixtures/stripe-provider-fake.ts` needs no
    network and can hold back an answer.
  - _Does not show:_ with the fake, how Stripe behaves.
- **`TS-07` Mail.**
  - Write a small server that accepts Resend's send call, stores it and returns an id.
    `scripts/e2e/run-n2-on-proof.mts` sets `RESEND_BASE_URL` to a local address.
  - Resend's default limit is 10 requests a second for a whole team, over all its keys. Beyond that it answers 429
    (Resend limits). Count across all tenants together.
  - Useful faults are a lost reply, a delivery event before the reply, and an event sent twice. Resend has addresses
    that simulate a bounce, a complaint and a suppression (Resend test addresses).
- **`TS-08` Accounting systems.** Record exchanges once, remove tokens and names, and note the date, because a
  recording ages. For an unknown outcome, let the write arrive and drop the reply.
- **`TS-09` Models.** Record a refusal, a timeout, an answer that stops halfway, one that breaks the schema, and one
  that asks for an unknown tool. _Does not show:_ how good a model is.
- **`TS-10` Payroll and bank files.** Keep them small enough to check by eye. Add a repeated line that is genuine and
  a total that is off by one cent.
- **`TS-11` People** cannot be simulated. For **`TS-12` Load** see Ref 14.5.

### Ref 14.2 Making a race happen on purpose

_Plan:_ §8.2, `VAL-06`, `VAL-00C`, `VAL-00E-S2B1`.

The acceptance tests ask for separate connections, both orders and a real overlap. One way:

1. Open three connections: A, B and an observer.
2. Let A take its lock and stay in its transaction.
3. Start B without waiting for its answer.
4. Let the observer ask who blocks B, with `pg_blocking_pids` (PostgreSQL system functions).
5. When A is in the list, let A commit or roll back. Then read B's result.
6. Start clean and swap A and B.

```ts
async function waitUntilBlocked(observer: Client, waiting: number, by: number) {
  const deadline = Date.now() + 10_000; // example
  while (Date.now() < deadline) {
    const { rows } = await observer.query(
      "select pg_blocking_pids($1) as pids",
      [waiting],
    );
    if (rows[0].pids.includes(by)) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("The two actions never overlapped");
}
```

Core uses this pattern in `tests/unit/acceptance/issue-2676/domain-world.ts`. Some races need something else:

- **No lock to wait on.** Put a pause between the check and the write, for example an advisory lock that only the test
  takes.
- **A crash between two steps.** End the session with `pg_terminate_backend` right after the first step. Run recovery
  and count the effects.
- **A race with an outside service.** Let the stand-in hold its reply until the test releases it.
- **Deadlocks.** Run the competing commands many times in random order and look for the error code `40P01`. A clean
  run is no proof.

### Ref 14.3 Planting a marker and searching for it

_Plan:_ `VAL-00C`, `VAL-00A-S1`, `VAL-18a`, `TS-02`.

A marker is an invented word that occurs nowhere else. Use a different one in the subject, body, sender's address,
attachment name and attachment content, so that a hit tells you what leaked.

- **Show that the search works.** Run it first where the marker belongs.
- **Look for other forms,** such as base64, hex, URL-encoded and lower case. A search index may hold only the stem of
  a word, so choose a marker that a stemmer leaves alone.
- **Search everything and not a list of tables.** A data-only `pg_dump` covers every table. Add stored objects, logs,
  workflow events, the mail recorder, error reports and the browser's storage.
- **Unpack first.** A compressed file hides its text.
- **Know what a dump leaves out.** Dead rows, the write-ahead log and backups can still hold the text.
- **Search twice.** A late background job can write the marker back.

### Ref 14.4 Comparing answers byte for byte

_Plan:_ `VAL-18a`, `VAL-00A-S1`, `[M-CARE]`.

- **Prepare two tenants** that differ only in the hidden record, with the same names, counts and dates.
- **Send the same request** to both. Compare the status, the headers and the raw body before anything parses it.
- **Fix what may differ.** Hold clocks, request ids and tenant ids still, or replace them by a fixed text. Each
  replacement can hide a leak, so keep them few.
- **Compare more than the page.** Include counts, cursors, sort order, suggestions, error texts and exports.
- **Time.** Equal bytes can arrive at different speeds. Compare many requests in mixed order.

### Ref 14.5 Sample workloads

_Plan:_ §8.2, `VAL-11-1Ab`, `VAL-11a`, `VAL-11b`, `TS-12`, `PQ-14`.

§8.2 has the targets. The sizes below are examples.

| For          | Quiet run                                                               | Added in the busy run                                                                                        |
| ------------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `VAL-11-1Ab` | A tenant receives 2 messages a second and writes audit rows             | One conversation is sealed every 10 seconds                                                                  |
| `VAL-11a`    | Tenant B sends 5 requests a second and gets a Stripe event every second | Tenant A exports, issues 5,000 receipts, rebuilds an index, claims accounts, changes roles and runs 5 agents |
| `VAL-11b`    | Tenant C sends a Support reply every 5 seconds                          | Tenants A and B each queue 2,000 messages at once                                                            |

- **Run quiet, busy and quiet again.** If the quiet runs differ much, suspect the machine.
- **Collect enough requests.** Of 1,000 requests only 10 lie above p99.
- **Send at a fixed rate.** A client that waits for each answer hides delay.
- **Watch MultiXact ids.** Read `mxid_age(datminmxid)` from `pg_database` before and after, and compare it with
  `autovacuum_multixact_freeze_max_age` (PostgreSQL vacuuming).

### Ref 14.6 The fourteen local proofs

_Plan:_ §4, `EMP-01` to `EMP-14`.

These ran locally in December 2026 on sample data. Those that read Core read an older commit (`3e6982f71a`). None is a
pass for a mark in §8.2.

| Proof    | What was tried                                                                 | What came out                                                                                                                                                                                    | What it does not show                                        |
| -------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| `EMP-01` | Range exclusion rules with an empty `search_path`, PostgreSQL 17.11            | The plain operator works, and `OPERATOR(extensions.&&)` does not parse. A schema-only dump left out the extension `btree_gist`.                                                                  | A full restore                                               |
| `EMP-02` | Replay of the 256 forward migrations of that commit                            | All ran. All 190 tenant tables forced row security. Of 349 definer functions, 9 left `pg_temp` out of their path.                                                                                | The chain of today, which is longer                          |
| `EMP-03` | Row security on 1 million rows, with permissions kept in tables                | A refused scan of a whole tenant took 173–218 ms, and 2–3 ms with a tenant list per capability.                                                                                                  | Core's own policies. It was a prototype (`VAL-02`).          |
| `EMP-04` | A correction to one line of a split gift                                       | The view for effective lines turned $60/$40 into $30/$20 and then $22.22/$17.78.                                                                                                                 | The view of today. Stage `0e` settles it (`VAL-00D`).        |
| `EMP-05` | A small double-entry ledger per Fund with balances between Funds               | 552 of 552 cases balanced, and posting against closing held under concurrency.                                                                                                                   | Accounting policy, or Core's ledger                          |
| `EMP-06` | Vector search with pgvector 0.8.0, 1,000 tenants, up to 1 million rows         | An exact filtered scan found everything (15–40 ms at 1 million rows). A shared HNSW index without iterative scans found 1.5–3.3%, a shared IVFFlat index 61.7%, and partitions per tenant 99.5%. | Real questions. The queries were synthetic (`VAL-08`).       |
| `EMP-07` | A table that anchors different kinds of subject, with history in two time axes | It needed a deferred check in the reverse direction. Joins that fan out counted twice. Without a partial index, 5,001 expired rows raised the pages read from 49 to 10,159.                      | Use at size in Core (`VAL-01`)                               |
| `EMP-08` | The donor site's reader for published pages                                    | 6 of 6 calls answered 404, also for a live release.                                                                                                                                              | The reader of today                                          |
| `EMP-09` | A count of use cases and modules covered on paper                              | 27 of 27 and 32 of 32                                                                                                                                                                            | That anything works                                          |
| `EMP-10` | Matching ontology terms by keyword                                             | It confused a ledger posting with a social post.                                                                                                                                                 | A good mapping. Keywords only suggest candidates (`VAL-19`). |
| `EMP-11` | Time intervals with PostgreSQL 17.5 ranges                                     | All 225 pairs and days of 23 and 25 hours were right.                                                                                                                                            | Core's own dates                                             |
| `EMP-12` | The Python tool `dctap` 0.4.5                                                  | It kept an invalid Boolean without a warning.                                                                                                                                                    | Other versions                                               |
| `EMP-13` | Units and currencies in QUDT 3.5.4                                             | Dollar, euro and shilling all have the factor 1.0, so it cannot convert money. Exact sums with `BigInt` were right.                                                                              | A need for units in Core (`VAL-18e`)                         |
| `EMP-14` | One TypeScript definition as the source of several formats                     | It produced Zod, JSON Schema, a DCTAP table, a helpful error text and linked data. The two schemas agreed on 5 of 5 cases.                                                                       | The ontology package itself (`VAL-17`)                       |

## Ref 15. Later work

The plan decides whether and when something from §1A.7, `GL-004` or the studies in §8.2 is built. This chapter helps
to recognise a real need and run a fair study. A number that the plan does not state is an example.

### Ref 15.1 What would call each accounting item forward

_Plan:_ §3.6(4.1), `GL-004`, §1A.7.

Each line names an event that would show a real need.

#### Currency

- **Exchange rates, gains and losses, and foreign-currency accounts** (`FD-ACCT-01`). An entity opens an account in
  another currency, or cannot avoid owing or being owed an amount in one.

#### Statements and periods

- **Cash-basis statements.** An organization reports that way.
- **Direct-method cash flows.** A lender asks.
- **A different definition of cash.** An entity's CPA needs one. §3.6(4.8) says what holds until then.
- **Short fiscal years.** An entity with Native books changes its year end.
- **A separate audit-adjustment period.** An auditor asks.
- **Report builders.** A second organization needs what the fixed reports cannot give.
- **A mid-year opening that carries the year's activity.** An entity that starts in mid-year wants whole-year
  statements.

#### Payments and subledgers

- **Check printing.** An entity prints checks itself every week.
- **Bank payment files** (`FD-ACCT-09`). Payment runs are too long to enter by hand, for example over 20 payments, and
  counsel has answered (`PQ-17`).
- **Customer invoices.** An entity sells on credit, or has grants that are paid for work done.
- **A promises engine** (Phase 16). A campaign brings written pledges over several years.
- **Multi-year outgoing grants.** An entity commits to pay a grantee over more than one year.
- **A fixed-asset subledger.** The asset list is too long to work by hand, for example over 50 items.

#### Operations

- **Live bank feeds.** Statement files become a burden, for example over 250 lines a month.
- **OFX and QFX files.** An entity's bank offers one of them and no usable CSV.
- **Scheduled entries.** Finance repeats many entries a month, for example over 20.
- **More than two approval steps.** A finance team grows, for example past five people.
- **Bill approvers outside finance.** Program leaders approve costs.
- **Forecasts.** A board plans with more than one scenario.
- **Bulk reclassification.** A restatement moves many lines.
- **Payroll connections.** Importing the payroll file is a burden.
- **Effort reporting.** A federal award pays part of a salary. 2 CFR 200.430 covers those records (Uniform Guidance,
  compensation).
- **Finance roles limited to one Fund.** A reviewer may see only one.
- **Logins for outside reviewers.** Phase 12 has a group with no staff permissions, and exports do not serve an
  auditor well enough.

#### Compliance

- **Workpapers for Forms 1099 and 990, foreign accounts, related parties and unrelated income.** For each, the first
  live entity that has the matter.
- **The IRS 1099 upload file.** An entity files too many forms to type in.
- **Forms 8282, 1098-C and 1042-S.** The first case of each: donated property sold, a donated car, a reportable
  payment to a foreign person.
- **The schedule of federal awards.** The first such award.

#### Structures

- **Endowments under UPMIFA, split-interest agreements and non-U.S. entities.** The first organization that has one.

#### Unattended posting by an agent

- **`FD-AUTH-03`.** One routine kind of entry returns every month and people approve it unchanged each time, such as a
  bank fee of $25.00 under a rule that a person confirmed. §3.6(4.1) lists what this never covers.

### Ref 15.2 Suggested numbers and method for the studies

_Plan:_ §8.2, §1A.7.

§8.2 has the triggers. A fair study writes its numbers down first and uses data that did not shape the design.

- **`VAL-01` Subjects that are not a person or organization.** Compare one shared anchor table with a direct key, on 1
  million rows for a tenant. _Suggested:_ p95 is at most 15% and at most 10 ms slower. No link crosses a tenant,
  erasure leaves no loose reference, and no care kind is in the table.
- **`VAL-02` Permissions that a tenant can configure.** Run every role and capability through the code mapping and the
  new tables. _Suggested:_ no difference at all, a p95 of at most 5 ms for the check on a busy path, and at most 10%
  slower than today.
- **`VAL-08` Vector search.** Collect at least 1,000 real questions with known right results, over at least 100,000
  rows. Compare text search, an exact scan within the tenant and an index per tenant. _Suggested:_ the index finds at
  least 98% of the exact scan's top ten, its p95 is at least 25% lower, and it beats text search. `EMP-06` speaks
  against one index shared by tenants.
- **`VAL-09` A scheduling solver.** Give the solver and the plain code the same past schedules. One search worker and
  a fixed seed make a run repeatable.
- **`VAL-10` Stored AI memory.** Replay the documented mistake with and without the memory, judged by someone who does
  not know which is which. Seal or erase the source and look for its content in the memory and in workflow events (Ref
  14.3).
- **`VAL-15` Views defined as data.** Build the real user's view both ways. _Suggested:_ no field shown that the field
  policies hide, no WCAG 2.2 AA violation, and clearly less work than with Phase 11.
- **`VAL-18d` A policy language.** Put many generated requests to the present code and the new engine. One different
  answer is a counterexample.
- **`VAL-18e` Exact units.** Use whole-number fractions. Convert there and back, and compare with published exact
  values.
- **`VAL-19` Guided column mapping.** Hold back some real import files. _Suggested:_ at least 90% of columns mapped
  correctly, with at most 20 questions.
- **Automatic clearing of Support conversations** (`FD-TRIAGE-01`). The plan fixes the 300 conversations and the zero.
  If 1% of clearances were wrong, a clean run of 300 would happen less than once in 20 tries (0.99^300 is about 4.9%).
  This holds only if the 300 resemble real mail and were not used for tuning.

## Ref 16. Sources

The pages behind the outside facts in this file, with the day each was last read. A vendor can change its behaviour or
its page at any time. Check a page again before you rely on a limit or a rule from it.

- **26 CFR 1.1461-2.** Adjustments for overwithholding or underwithholding of tax, Cornell Legal Information
  Institute, https://www.law.cornell.edu/cfr/text/26/1.1461-2. Checked 22 December 2026. Used in Ref 11.4 for excess
  tax withheld from foreign payees.
- **26 CFR 1.6041-1.** Return of information as to payments, Cornell Legal Information Institute,
  https://www.law.cornell.edu/cfr/text/26/1.6041-1. Checked 22 December 2026. Used in Ref 11.4 for card payments.
- **26 CFR 1.62-2.** Reimbursements and other expense allowance arrangements, Cornell Legal Information Institute,
  https://www.law.cornell.edu/cfr/text/26/1.62-2. Checked 10 December 2026. Used in Ref 11.5 for card charges that may
  be pay.
- **26 CFR 31.6413(a)-3.** Repayment by payor of tax erroneously collected from payee, Cornell Legal Information
  Institute, https://www.law.cornell.edu/cfr/text/26/31.6413(a)-3. Checked 22 December 2026. Used in Ref 11.4 for
  refunding tax withheld in error.
- **26 USC 3406.** Backup withholding, Cornell Legal Information Institute,
  https://www.law.cornell.edu/uscode/text/26/3406. Checked 22 December 2026. Used in Ref 11.4 for when payments for
  services count.
- **31 CFR 1010.420.** Records of persons having financial interests in foreign financial accounts, Cornell Legal
  Information Institute, https://www.law.cornell.edu/cfr/text/31/1010.420. Checked 22 December 2026. Used in Ref 11.4
  for the content of the record.
- **ASC 230.** Statement of Cash Flows, Financial Accounting Standards Board, read on PwC Viewpoint,
  https://viewpoint.pwc.com. Checked 22 December 2026. Used in Ref 11.9 for gifts limited to long-lived assets or
  endowment (230-10-45-14).
- **ASC 958-210.** Not-for-Profit Entities, Balance Sheet, Financial Accounting Standards Board, read on PwC
  Viewpoint,
  https://viewpoint.pwc.com/dt/us/en/fasb/GAAP/Codification/Codification/Codification/Industry/Not-for-Profit_Entities/Balance_Sheet/958-210-45.html.
  Checked 22 December 2026. Used in Ref 11.9 for cash limited to long-term use (45-6).
- **ASU 2016-14.** Presentation of Financial Statements of Not-for-Profit Entities, Financial Accounting Standards
  Board, https://storage.fasb.org/ASU_2016-14.pdf. Checked 22 December 2026. Used in Ref 10.5 to Ref 10.9 for the ASC
  958 paragraphs on classes, expenses, releases, designations, loans between Funds, agents and promises, and in Ref
  11.6 and Ref 11.9 for net asset classes, functional expenses, cost allocation and liquidity, which were read through
  the FASB project page and PwC Viewpoint.
- **ASU 2016-18.** Statement of Cash Flows, Restricted Cash, Financial Accounting Standards Board, read on PwC
  Viewpoint. Checked 22 December 2026. Used in Ref 11.9 for restricted cash in the statement.
- **ASU 2018-08.** Clarifying the Scope and the Accounting Guidance for Contributions Received and Contributions Made,
  Financial Accounting Standards Board, https://storage.fasb.org/ASU_2018-08.pdf. Checked 22 December 2026. Used in
  Ref 10.9 and Ref 10.10 for conditions and the same-period choice.
- **ASU 2020-07.** Presentation and Disclosures by Not-for-Profit Entities for Contributed Nonfinancial Assets,
  Financial Accounting Standards Board, https://storage.fasb.org/ASU_2020-07.pdf. Checked 22 December 2026. Used in
  Ref 10.9 for gifts in kind.
- **Atlas storage tests.** Storage setup, Wisecom, https://docs.atlas.wisecom.fi/self-hosting/storage. Checked 22
  December 2026. A third party's own tests. Used in Ref 7.4 for Backblaze's reported `501`, Garage and Ceph RGW
  18.2.4.
- **Backblaze Object Lock.** Cloud Storage Object Lock, Backblaze,
  https://www.backblaze.com/docs/cloud-storage-object-lock. Checked 22 December 2026. Used in Ref 7.4 for the modes
  and the range of 1 to 3,000 days.
- **Backblaze S3 Put Object.** S3 Put Object, Backblaze, https://www.backblaze.com/apidocs/s3-put-object. Checked 22
  December 2026. Used in Ref 7.4: the page lists no `If-None-Match`.
- **Ceph RGW S3 API.** Ceph Object Gateway S3 API, Ceph, https://docs.ceph.com/en/latest/radosgw/s3/. Checked 22
  December 2026. Used in Ref 7.4 for Object Lock.
- **CIMD draft.** OAuth Client ID Metadata Document, draft 03 of 2 November 2026, IETF work in progress,
  https://datatracker.ietf.org/doc/draft-ietf-oauth-client-id-metadata-document/. Checked 22 December 2026 (opening
  pages). Used in Ref 4.5 for client documents.
- **Cloudflare R2 bucket locks.** Bucket locks, Cloudflare,
  https://developers.cloudflare.com/r2/buckets/bucket-locks/. Checked 22 December 2026. Used in Ref 7.4 for who can
  remove a lock rule.
- **Cloudflare R2 S3 API.** S3 API compatibility, Cloudflare, https://developers.cloudflare.com/r2/api/s3/api/.
  Checked 22 December 2026. Used in Ref 7.4 for conditional writes and the missing Object Lock and versioning.
- **FAS 116.** Accounting for Contributions Received and Contributions Made, paragraphs 20 and 21, Financial
  Accounting Standards Board, https://storage.fasb.org/fas116.pdf. Checked 22 December 2026. Used in Ref 10.7 for the
  discount on a promise. It is now part of ASC 958.
- **FAS 136.** Transfers of Assets to a Not-for-Profit Organization or Charitable Trust That Raises or Holds
  Contributions for Others, paragraph 12, Financial Accounting Standards Board, https://storage.fasb.org/fas136.pdf.
  Checked 22 December 2026. Used in Ref 10.9 for the power to redirect a gift. It is now part of ASC 958-605.
- **FAS 154.** Accounting Changes and Error Corrections, paragraph 25, Financial Accounting Standards Board,
  https://storage.fasb.org/fas154.pdf. Checked 22 December 2026. Used in Ref 10.9 for errors in earlier years. It is
  now part of ASC 250.
- **Garage S3 compatibility.** S3 Compatibility status, Deuxfleurs,
  https://garagehq.deuxfleurs.fr/documentation/reference-manual/s3-compatibility/. Checked 22 December 2026. Used in
  Ref 7.4 for the missing Object Lock.
- **GNU AGPL.** GNU Affero General Public License, version 3, Free Software Foundation,
  https://www.gnu.org/licenses/agpl-3.0.txt. Checked 22 December 2026. Used in Ref 13.6 for section 13.
- **Intuit journal entry.** JournalEntry, Intuit Developer,
  https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/journalentry. Checked 22 December 2026. Used in Ref 9.12 for lines on receivables and payables.
- **Intuit limits.** API call limits and throttles, QuickBooks Online, Intuit Developer,
  https://developer.intuit.com/app/developer/qbo/docs/learn/limits-and-throttles. Checked 22 December 2026. Used in
  Ref 9.12 for request rates and HTTP 429.
- **Intuit OAuth.** Set up OAuth 2.0, Intuit Developer,
  https://developer.intuit.com/app/developer/qbo/docs/develop/authentication-and-authorization/oauth-2.0. Checked 22
  December 2026. Used in Ref 9.12 for the five-year limit of a refresh token.
- **Intuit request ids.** Basic ID and field definitions for the QuickBooks Online Accounting API, Intuit Developer,
  https://developer.intuit.com/app/developer/qbo/docs/learn/learn-basic-field-definitions. Checked 22 December 2026.
  Used in Ref 9.12 for `requestid` and the length of `DocNumber`.
- **Intuit scopes.** Learn about scopes, Intuit Developer,
  https://developer.intuit.com/app/developer/qbo/docs/learn/scopes. Checked 22 December 2026. Used in Ref 9.12 for the
  one accounting scope.
- **Intuit tokens.** Handling OAuth token expiration with the QuickBooks Online API, Intuit Developer Help,
  https://help.developer.intuit.com/s/article/Handling-OAuth-token-expiration. Checked 22 December 2026. Used in Ref
  9.11 and Ref 9.12 for how long tokens last and when they change.
- **Intuit usage limits.** Learn about usage limits, Intuit QuickBooks,
  https://quickbooks.intuit.com/learn-support/en-us/help-article/intuit-subscriptions/learn-usage-limits-quickbooks-online/L6THMltE4_US_en_US.
  Checked 22 December 2026. Used in Ref 9.12 for classes and locations by plan.
- **IRC 170(f)(8).** 26 U.S. Code § 170, Charitable, etc., contributions and gifts, Legal Information Institute,
  https://www.law.cornell.edu/uscode/text/26/170. Checked 22 December 2026. Used in Ref 8.6 for the acknowledgment of
  gifts of 250 dollars or more.
- **IRC 6115.** 26 U.S. Code § 6115, Disclosure related to quid pro quo contributions, Legal Information Institute,
  https://www.law.cornell.edu/uscode/text/26/6115. Checked 22 December 2026. Used in Ref 8.6 for the statement above
  75 dollars and the exception for religious benefits.
- **IRC 6714.** 26 U.S. Code § 6714, Failure to meet disclosure requirements applicable to quid pro quo contributions,
  Legal Information Institute, https://www.law.cornell.edu/uscode/text/26/6714. Checked 22 December 2026. Used in Ref
  8.6 for the penalty.
- **IRS 1099 instructions.** Instructions for Forms 1099-MISC and 1099-NEC, Internal Revenue Service,
  https://www.irs.gov/instructions/i1099mec. Checked 22 December 2026. Used in Ref 11.4 for reporting floors, backup
  withholding and card payments.
- **IRS donor control.** Donor Control, Exempt Organizations continuing education text for 1999, Internal Revenue
  Service, https://www.irs.gov/pub/irs-tege/eotopico99.pdf. Checked 22 December 2026 in search excerpts. Used in Ref
  10.9 for the control test of Revenue Ruling 62-113.
- **IRS FBAR manual.** Internal Revenue Manual 4.26.16, Report of Foreign Bank and Financial Accounts, Internal
  Revenue Service, https://www.irs.gov/irm/part4/irm_04-026-016. Checked 22 December 2026. Used in Ref 11.4 for the
  start of the five years.
- **IRS Publication 1281.** Backup Withholding for Missing and Incorrect Name/TINs, Internal Revenue Service,
  https://www.irs.gov/pub/irs-pdf/p1281.pdf. Checked 22 December 2026. Used in Ref 11.4 for the B-Notice periods.
- **IRS Publication 1771.** Charitable Contributions: Substantiation and Disclosure Requirements, Rev. 11-2023,
  Internal Revenue Service, https://www.irs.gov/pub/irs-pdf/p1771.pdf. Checked 22 December 2026. Used in Ref 8.6 for
  the 75 dollar test, small tokens and visibility.
- **IRS Publication 515.** Withholding of Tax on Nonresident Aliens and Foreign Entities, Internal Revenue Service,
  https://www.irs.gov/publications/p515. Checked 22 December 2026. Used in Ref 11.4 for the source of pay for
  services.
- **IRS quid pro quo.** Charitable contributions, quid pro quo contributions, Internal Revenue Service,
  https://www.irs.gov/charities-non-profits/charitable-organizations/charitable-contributions-quid-pro-quo-contributions.
  Checked 22 December 2026. Used in Ref 10.7 for the disclosure above 75 dollars.
- **IRS Schedule F.** Instructions for Schedule F (Form 990), Internal Revenue Service,
  https://www.irs.gov/instructions/i990sf. Checked 22 December 2026. Used in Ref 10.8 for regions and bank fees.
- **IRS Topic 307.** Backup withholding, Internal Revenue Service, https://www.irs.gov/taxtopics/tc307. Checked 22
  December 2026. Used in Ref 11.4 for the rate and when it applies.
- **IRS W-8 instructions.** Instructions for the Requester of Forms W-8, Internal Revenue Service,
  https://www.irs.gov/pub/irs-pdf/iw8.pdf. Checked 22 December 2026. Used in Ref 11.4 for the 30% rate and how long a
  form lasts.
- **MCP authorization.** Authorization, Model Context Protocol specification 2026-07-28,
  https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization. Checked 22 December 2026. Used in Ref
  4.5 for the order of the connection flow, protected-resource metadata, `resource` and audience.
- **MCP caching.** Caching, Model Context Protocol specification 2026-07-28,
  https://modelcontextprotocol.io/specification/2026-07-28/server/utilities/caching. Checked 22 December 2026. Used in
  Ref 3.8 and Ref 4.6 for `cacheScope` and `ttlMs`.
- **MCP registration.** Client registration, Model Context Protocol specification 2026-07-28,
  https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration. Checked 22
  December 2026. Used in Ref 4.5 for metadata documents and the deprecation of dynamic registration.
- **MCP security.** Authorization security considerations, Model Context Protocol specification 2026-07-28,
  https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/security-considerations. Checked 22
  December 2026. Used in Ref 4.5 for PKCE, showing the return host, and fetching a client's document.
- **MCP tools.** Tools, Model Context Protocol specification 2026-07-28,
  https://modelcontextprotocol.io/specification/2026-07-28/server/tools. Checked 22 December 2026. Used in Ref 3.3 and
  Ref 4.6 for the fields of a tool, its order in the list and results.
- **MCP transport.** Streamable HTTP transport, Model Context Protocol specification 2026-07-28,
  https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http. Checked 22 December 2026.
  Used in Ref 4.6 for `Origin` and closed streams.
- **MDN nosniff.** X-Content-Type-Options, MDN Web Docs,
  https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/X-Content-Type-Options. Checked 22 December 2026. Used in Ref 5.9 for downloads.
- **MinIO repository.** minio/minio, MinIO, https://github.com/minio/minio. Checked 22 December 2026. Used in Ref 7.4:
  archived, with a notice that it is not maintained.
- **Next.js route groups.** Route Groups, Vercel,
  https://nextjs.org/docs/app/api-reference/file-conventions/route-groups. Checked 22 December 2026. Used in Ref 5.12
  for several root layouts.
- **pg_restore.** PostgreSQL 17, pg_restore, https://www.postgresql.org/docs/17/app-pgrestore.html. Checked 22
  December 2026. Used in Ref 10.2 for `--disable-triggers`.
- **PostgreSQL ALTER TABLE.** ALTER TABLE, PostgreSQL 17 documentation,
  https://www.postgresql.org/docs/17/sql-altertable.html. Checked 22 December 2026. Used in Ref 5.8 for `SET SCHEMA`,
  in Ref 6.12 for the lock at rollout, in Ref 8.8 for `NOT VALID`, and in Ref 11.13 for trigger modes during a load.
- **PostgreSQL constraints.** PostgreSQL 17, 5.5 Constraints, https://www.postgresql.org/docs/17/ddl-constraints.html.
  Checked 22 December 2026. Used in Ref 10.2 for what a `CHECK` sees and for null values.
- **PostgreSQL CREATE INDEX.** PostgreSQL 17 documentation, https://www.postgresql.org/docs/17/sql-createindex.html.
  Checked 22 December 2026. Used in Ref 6.12 for building an index while writes continue.
- **PostgreSQL CREATE POLICY.** PostgreSQL 17 documentation, https://www.postgresql.org/docs/17/sql-createpolicy.html.
  Checked 22 December 2026. Used in Ref 6.8 for restrictive policies.
- **PostgreSQL date and time.** Date/Time Functions and Operators, PostgreSQL Global Development Group,
  https://www.postgresql.org/docs/current/functions-datetime.html. Checked 22 December 2026. Used in Ref 5.6 for
  `clock_timestamp()`.
- **PostgreSQL dependencies.** Dependency Tracking, PostgreSQL Global Development Group,
  https://www.postgresql.org/docs/17/ddl-depend.html. Checked 22 December 2026. Used in Ref 8.5 for function bodies
  written as strings.
- **PostgreSQL insert.** INSERT, PostgreSQL 17, https://www.postgresql.org/docs/17/sql-insert.html. Checked 22
  December 2026. Used in Ref 4.7 and Ref 4.10 for `ON CONFLICT`.
- **PostgreSQL isolation.** Transaction Isolation, PostgreSQL 17 documentation,
  https://www.postgresql.org/docs/17/transaction-iso.html. Checked 22 December 2026. Used in Ref 4.12 and Ref 4.15 for
  waiting statements, in Ref 6.8 for the second look at a row after a lock wait, in Ref 10.2 for what a statement sees
  after a wait, and in Ref 11.7 for what a statement sees.
- **PostgreSQL locking.** Explicit Locking, PostgreSQL 17 documentation,
  https://www.postgresql.org/docs/17/explicit-locking.html. Checked 22 December 2026. Used in Ref 4.12 and Ref 4.15
  for row locks, in Ref 5.5 and Ref 6.8 for row locks and deadlocks, in Ref 6.13 for the shared lock, in Ref 8.7 for
  `SHARE ROW EXCLUSIVE` against inserts, and in Ref 11.7 for `FOR SHARE` and `FOR UPDATE`.
- **PostgreSQL privileges.** Privileges, PostgreSQL 17, https://www.postgresql.org/docs/17/ddl-priv.html. Checked 22
  December 2026. Used in Ref 4.3 for the default on functions.
- **PostgreSQL ranges.** Range Functions and Operators, PostgreSQL 17,
  https://www.postgresql.org/docs/17/functions-range.html. Checked 22 December 2026. Used in Ref 3.5 for `<<` and
  `-|-`.
- **PostgreSQL recovery.** Continuous archiving and point-in-time recovery, PostgreSQL 17 documentation,
  https://www.postgresql.org/docs/17/continuous-archiving.html. Checked 22 December 2026. Used in Ref 7.6 for the new
  timeline after a recovery, and in Ref 14.1 for recovery to a point in time.
- **PostgreSQL row security.** Row Security Policies, PostgreSQL 17 documentation,
  https://www.postgresql.org/docs/17/ddl-rowsecurity.html. Checked 22 December 2026. Used in Ref 6.8 for foreign-key
  checks that ignore row security.
- **PostgreSQL system functions.** System information functions, PostgreSQL 17 documentation,
  https://www.postgresql.org/docs/17/functions-info.html. Checked 22 December 2026. Used in Ref 7.6 for
  `pg_control_system`, `pg_control_checkpoint` and `pg_postmaster_start_time`, and in Ref 14.2 for `pg_blocking_pids`.
- **PostgreSQL triggers.** CREATE TRIGGER, PostgreSQL Global Development Group,
  https://www.postgresql.org/docs/current/sql-createtrigger.html. Checked 22 December 2026. Used in Ref 5.5 for what
  `UPDATE OF` misses and when a `WHEN` condition is evaluated.
- **PostgreSQL vacuuming.** Routine vacuuming, PostgreSQL 17 documentation,
  https://www.postgresql.org/docs/17/routine-vacuuming.html. Checked 22 December 2026. Used in Ref 4.12 for MultiXact
  ids, and in Ref 14.5 for MultiXact age.
- **PostgreSQL volatility.** PostgreSQL 17, 36.7 Function Volatility Categories,
  https://www.postgresql.org/docs/17/xfunc-volatility.html. Checked 22 December 2026. Used in Ref 11.7 for functions
  that read after a lock.
- **PostgREST authentication.** Authentication, PostgREST 13, https://docs.postgrest.org/en/v13/references/auth.html.
  Checked 22 December 2026. Used in Ref 4.15 for role switching, clock difference and audience.
- **PostgREST transactions.** Transactions, PostgREST,
  https://docs.postgrest.org/en/stable/references/transactions.html. Checked 22 December 2026 in the source of the
  page in the PostgREST repository. Used in Ref 5.3 for which calls may write.
- **PROV-O.** The PROV Ontology, W3C, https://www.w3.org/TR/prov-o/. Checked 22 December 2026. Used in Ref 3.5 for
  acting on behalf of a person.
- **PwC contributions made.** ASC 720-25-25, Contributions Made, Recognition, read on PwC Viewpoint,
  https://viewpoint.pwc.com/dt/us/en/fasb/GAAP/Codification/Codification/Codification/Expenses/Other_Expenses/Contributions_Made/720-25-25.html.
  Checked 22 December 2026. Used in Ref 10.9 for outgoing grants.
- **PwC restrictions.** Not-for-profit entities guide, section 6.7, Donor-imposed restrictions, PwC Viewpoint,
  https://viewpoint.pwc.com/dt/us/en/pwc/accounting_guides/not-for-profit-entities/Not-for-profit-entities/Nfp06_1/67_Donorimposed_restrictions_14.html.
  Checked 22 December 2026. Used in Ref 10.9 for the present wording and numbering of ASC 958.
- **QuickBooks CSV format.** Format CSV files in Excel to get bank transactions into QuickBooks, Intuit,
  https://quickbooks.intuit.com/learn-support/en-us/help-article/bank-transactions/format-csv-files-excel-bank-transactions-quickbooks/L4BjLWckq_US_en_US.
  Checked 22 December 2026. Used in Ref 11.1 for the column that a payment stands in.
- **Resend attachments.** Process Receiving Attachments, Resend,
  https://resend.com/docs/dashboard/receiving/attachments.md. Checked 22 December 2026. Used in Ref 6.5 for the life
  of a download link.
- **Resend email.bounced.** Webhook event, Resend, https://resend.com/docs/webhooks/emails/bounced.md. Checked 22
  December 2026. Used in Ref 6.14 for what a bounce names.
- **Resend email.received.** Webhook event, Resend, https://resend.com/docs/webhooks/emails/received.md. Checked 22
  December 2026. Used in Ref 6.9 for the fields of an arriving message.
- **Resend idempotency keys.** Resend, https://resend.com/docs/dashboard/emails/idempotency-keys.md. Checked 22
  December 2026. Used in Ref 6.10 for the life of a key and changed content.
- **Resend limits.** Usage limits, Resend, https://resend.com/docs/api-reference/rate-limit. Checked 22 December 2026.
  Used in Ref 14.1 for the default limit of a team and the 429 answer.
- **Resend list attachments.** List Attachments (received email), Resend,
  https://resend.com/docs/api-reference/emails/list-received-email-attachments.md. Checked 22 December 2026. Used in
  Ref 6.5 for pages and `has_more`.
- **Resend retrieve email.** Resend, https://resend.com/docs/api-reference/emails/retrieve-email.md. Checked 22
  December 2026. Used in Ref 6.14 for the `message_id` that was really sent.
- **Resend send email.** Resend, https://resend.com/docs/api-reference/emails/send-email.md. Checked 22 December 2026.
  Used in Ref 6.14 for custom headers and the limit on `to`.
- **Resend suppressions.** Email Suppressions, Resend, https://resend.com/docs/dashboard/emails/email-suppressions.md.
  Checked 22 December 2026. Used in Ref 6.14 for the provider's own suppression list.
- **Resend test addresses.** Send test emails, Resend, https://resend.com/docs/dashboard/emails/send-test-emails.
  Checked 22 December 2026. Used in Ref 14.1 for simulated bounces, complaints and suppressions.
- **Resend webhook retries.** Retries and Replays, Resend, https://resend.com/docs/webhooks/retries-and-replays.md.
  Checked 22 December 2026. Used in Ref 6.11 for the schedule of attempts and replays by hand.
- **RFC 5322.** Internet Message Format, section 3.6.4, IETF, https://www.rfc-editor.org/rfc/rfc5322.txt. Checked 22
  December 2026. Used in Ref 6.14 for `In-Reply-To` and `References`.
- **RFC 6266.** Use of the Content-Disposition Header Field in HTTP, IETF, https://www.rfc-editor.org/rfc/rfc6266.
  Checked 22 December 2026. Used in Ref 5.9 for downloads.
- **RFC 7591.** OAuth 2.0 Dynamic Client Registration Protocol, IETF, https://www.rfc-editor.org/rfc/rfc7591.html.
  Checked 22 December 2026 (opening pages). Used in Ref 4.5 for registration.
- **RFC 8058.** Signaling One-Click Functionality for List Email Headers, IETF,
  https://www.rfc-editor.org/rfc/rfc8058. Checked 22 December 2026. Used in Ref 12.2 and Ref 12.5 for unsubscribe
  requests and automatic fetches.
- **RFC 8414.** OAuth 2.0 Authorization Server Metadata, IETF, https://www.rfc-editor.org/rfc/rfc8414.html. Checked 22
  December 2026. Used in Ref 4.5 for server metadata and `code_challenge_methods_supported`.
- **RFC 8693.** OAuth 2.0 Token Exchange, IETF, https://www.rfc-editor.org/rfc/rfc8693.html. Checked 22 December 2026.
  Used in Ref 4.4 for the `act` claim.
- **RFC 8707.** Resource Indicators for OAuth 2.0, IETF, https://www.rfc-editor.org/rfc/rfc8707.html. Checked 22
  December 2026. Used in Ref 4.5 for `resource`.
- **RFC 8785.** JSON Canonicalization Scheme, RFC Editor, https://www.rfc-editor.org/rfc/rfc8785.txt. Checked 22
  December 2026. Used in Ref 11.11 for large numbers in canonical JSON.
- **RFC 9470.** OAuth 2.0 Step Up Authentication Challenge Protocol, IETF,
  https://www.rfc-editor.org/rfc/rfc9470.html. Checked 22 December 2026. Used in Ref 4.5 for the step-up answer.
- **RFC 9728.** OAuth 2.0 Protected Resource Metadata, IETF, https://www.rfc-editor.org/rfc/rfc9728.html. Checked 22
  December 2026. Used in Ref 4.5 for the resource's metadata.
- **S3 conditional writes.** How to prevent object overwrites with conditional writes, Amazon Web Services,
  https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html. Checked 22 December 2026. Used in Ref
  6.4 for storing an object only once, in Ref 7.3 for `If-None-Match`, `412`, `409` and delete markers, and in Ref
  14.1 for `If-None-Match` and the 412 answer.
- **S3 enforced conditional writes.** Enforce conditional writes on Amazon S3 buckets, Amazon Web Services,
  https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes-enforce.html. Checked 22 December 2026.
  Used in Ref 7.3 for the bucket policy.
- **S3 Object Lock.** Locking objects with Object Lock, Amazon Web Services,
  https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lock.html. Checked 22 December 2026. Used in Ref 7.3
  and Ref 7.4 for what a lock protects, delete markers, Compliance mode and extending a lock.
- **Schema.org terms.** Terms of service, Schema.org, https://schema.org/docs/terms.html. Checked 22 December 2026.
  Used in Ref 3.5 for the licence.
- **SeaweedFS issue 8073.** Conditional create on versioned and locked buckets, SeaweedFS,
  https://github.com/seaweedfs/seaweedfs/issues/8073. Checked 22 December 2026. Used in Ref 7.4 for the behaviour in
  4.07.
- **SeaweedFS Object Lock.** S3 Object Lock and Retention, SeaweedFS wiki,
  https://github.com/seaweedfs/seaweedfs/wiki/S3-Object-Lock-and-Retention. Checked 22 December 2026. Used in Ref 7.4
  for the lock and when it is chosen, and in Ref 14.1 for versioning and for switching Object Lock on when a bucket is
  created.
- **SeaweedFS pull request 8802.** Atomic conditional writes, SeaweedFS,
  https://github.com/seaweedfs/seaweedfs/pull/8802. Checked 22 December 2026. Used in Ref 7.4: merged in March 2026,
  and its commit is first contained in tag 4.18.
- **Sentry options.** Next.js SDK options, Sentry,
  https://docs.sentry.io/platforms/javascript/guides/nextjs/configuration/options/. Checked 22 December 2026. Used in
  Ref 5.10 for `beforeBreadcrumb`, `beforeSend` and `beforeSendTransaction`.
- **SHACL.** Shapes Constraint Language, W3C, https://www.w3.org/TR/shacl/. Checked 22 December 2026. Used in Ref 3.5
  for the shape of a report.
- **SKOS.** SKOS Simple Knowledge Organization System Reference, W3C, https://www.w3.org/TR/skos-reference/. Checked
  22 December 2026. Used in Ref 3.5 for labels and scope notes.
- **Stripe Connect subscriptions.** Create subscriptions with Connect, Stripe,
  https://docs.stripe.com/connect/subscriptions. Checked 22 December 2026. Used in Ref 13.2 for subscriptions after a
  disconnection.
- **Stripe Connect webhooks.** Connect webhooks, Stripe, https://docs.stripe.com/connect/webhooks. Checked 22 December 2026. Used in Ref 13.2 for `account.application.deauthorized`.
- **Stripe disputes.** How disputes work, Stripe, https://docs.stripe.com/disputes/how-disputes-work. Checked 22
  December 2026. Used in Ref 10.4 for the disputed amount.
- **Stripe list accounts.** List accounts (API v2), Stripe, https://docs.stripe.com/api/v2/core/accounts/list. Checked
  22 December 2026. Used in Ref 7.11 for finding connected accounts.
- **Stripe list events.** List all events, Stripe, https://docs.stripe.com/api/events/list. Checked 22 December 2026.
  Used in Ref 7.11 for the limit of 30 days.
- **Stripe meter events.** Create a billing meter event, Stripe,
  https://docs.stripe.com/api/billing/meter-event/create. Checked 22 December 2026. Used in Ref 13.7 for `identifier`
  and the age of a timestamp.
- **Stripe OAuth reference.** OAuth reference, Stripe, https://docs.stripe.com/connect/oauth-reference. Checked 22
  December 2026. Used in Ref 13.2 for the deauthorize call.
- **Stripe pause collection.** Pause payment collection, Stripe,
  https://docs.stripe.com/billing/subscriptions/pause-payment. Checked 22 December 2026. Used in Ref 7.11 for
  `keep_as_draft` and invoices from before the pause.
- **Stripe platform controls.** Platform controls in the Stripe Dashboard, Stripe,
  https://docs.stripe.com/connect/platform-controls-for-stripe-dashboard-accounts. Checked 22 December 2026. Used in
  Ref 13.2 for removing an account and its effects.
- **Stripe support on platform controls.** Platform controls for connected accounts, Stripe Support,
  https://support.stripe.com/questions/platform-controls-for-connected-accounts. Checked 22 December 2026. Used in Ref
  13.2 for who can disconnect.
- **Stripe test clocks.** Test your Billing integration, Stripe, https://docs.stripe.com/billing/testing. Checked 22
  December 2026. Used in Ref 14.1 for the limit of two billing intervals.
- **Stripe testing.** Test card numbers, Stripe, https://docs.stripe.com/testing. Checked 22 December 2026. Used in
  Ref 14.1 for cards that lead to a dispute.
- **Stripe webhooks.** Receive Stripe events in your webhook endpoint, Stripe, https://docs.stripe.com/webhooks.
  Checked 22 December 2026. Used in Ref 14.1 for forwarding events to a local address.
- **Supabase API keys.** API keys, Supabase, https://supabase.com/docs/guides/api/api-keys. Checked 22 December 2026.
  Used in Ref 5.9 for `BYPASSRLS`.
- **Supabase API security.** Securing your API, Supabase, https://supabase.com/docs/guides/api/securing-your-api.
  Checked 22 December 2026. Used in Ref 4.5 for the reach of `pgrst.db_pre_request`.
- **Supabase backups.** Database backups, Supabase, https://supabase.com/docs/guides/platform/backups. Checked 22
  December 2026. Used in Ref 7.5 for the passwords of custom roles, and in Ref 14.1 for passwords of custom roles and
  for stored files.
- **Supabase OAuth flows.** OAuth 2.1 Flows, Supabase, https://supabase.com/docs/guides/auth/oauth-server/oauth-flows.
  Checked 22 December 2026. Used in Ref 4.5 for what an OAuth access token carries and reaches, and the lack of custom
  scopes.
- **Supabase OAuth server.** Getting started with the OAuth 2.1 server, Supabase,
  https://supabase.com/docs/guides/auth/oauth-server/getting-started. Checked 22 December 2026. Used in Ref 4.5 for
  the skipped consent step, and in Ref 14.1 for the local settings.
- **Supabase OAuth tokens.** Token security and row security for OAuth clients, Supabase,
  https://supabase.com/docs/guides/auth/oauth-server/token-security. Checked 22 December 2026. Used in Ref 14.1 for
  the role in a token.
- **Supabase restore to a new project.** Restore to a new project, Supabase,
  https://supabase.com/docs/guides/platform/clone-project. Checked 22 December 2026. Used in Ref 7.9 and Ref 7.12 for
  what is copied and for extensions that start at once.
- **Supabase sessions.** User sessions, Supabase, https://supabase.com/docs/guides/auth/sessions. Checked 22 December 2026. Used in Ref 4.5 for the reuse of refresh tokens.
- **Supabase signing keys.** JWT Signing Keys, Supabase, https://supabase.com/docs/guides/auth/signing-keys. Checked
  22 December 2026. Used in Ref 4.15 for imported keys and caching.
- **Supabase standard uploads.** Standard uploads, Supabase,
  https://supabase.com/docs/guides/storage/uploads/standard-uploads. Checked 22 December 2026. Used in Ref 5.9 for
  uploads with only an `INSERT` policy.
- **Supabase storage access.** Storage access control, Supabase,
  https://supabase.com/docs/guides/storage/security/access-control. Checked 22 December 2026. Used in Ref 5.9 for
  signed addresses.
- **Supabase Storage S3 compatibility.** S3 Compatibility, Supabase,
  https://supabase.com/docs/guides/storage/s3/compatibility. Checked 22 December 2026. Used in Ref 7.4 for the missing
  Object Lock, versioning and conditional `PUT`.
- **Supabase token hook.** Custom Access Token Hook, Supabase,
  https://supabase.com/docs/guides/auth/auth-hooks/custom-access-token-hook. Checked 22 December 2026. Used in Ref 4.5
  for the documented values of `role`.
- **Tigris S3 API.** S3 API reference, Tigris Data, https://www.tigrisdata.com/docs/api/s3/. Checked 22 December 2026.
  Used in Ref 7.4 for Object Lock and conditional writes, by its own test of 8 December 2026.
- **Treasury Regulation 1.6115-1.** 26 CFR § 1.6115-1, Disclosure requirements for quid pro quo contributions, Legal
  Information Institute, https://www.law.cornell.edu/cfr/text/26/1.6115-1. Checked 22 December 2026. Used in Ref 8.6
  for the good faith estimate.
- **Uniform Guidance, compensation.** 2 CFR 200.430, Compensation, personal services, Legal Information Institute,
  https://www.law.cornell.edu/cfr/text/2/200.430. Checked 22 December 2026. Used in Ref 15.1 for effort reporting.
- **W3C ORG.** The Organization Ontology, W3C, https://www.w3.org/TR/vocab-org/. Checked 22 December 2026. Used in Ref
  3.5 for posts and sites.
- **Wasabi S3 API.** Wasabi S3 API Reference (PDF), Wasabi Technologies, https://docs.wasabi.com/. Checked 22 December 2026. Used in Ref 7.4 for both modes of Object Lock.
- **Xero bank transactions.** Accounting API Bank Transactions, Xero Developer,
  https://developer.xero.com/documentation/api/accounting/banktransactions. Checked 22 December 2026. Used in Ref 9.12
  for the type `RECEIVE`.
- **Xero CSV import.** Import a bank statement in CSV format, Xero Central,
  https://central.xero.com/0/article/Import-a-CSV-bank-statement. Checked 22 December 2026. Used in Ref 11.1 for
  unclear date formats.
- **Xero idempotency.** Idempotent requests, Xero Developer,
  https://developer.xero.com/documentation/guides/idempotent-requests/idempotency/. Checked 22 December 2026. Used in
  Ref 9.12 for the length and life of an `Idempotency-Key`.
- **Xero limits.** OAuth 2.0 API limits, Xero Developer,
  https://developer.xero.com/documentation/guides/oauth2/limits/. Checked 22 December 2026. Used in Ref 9.12 for call
  rates and `Retry-After`.
- **Xero manual journals.** Accounting API Manual Journals, Xero Developer,
  https://developer.xero.com/documentation/api/accounting/manualjournals. Checked 22 December 2026. Used in Ref 9.12
  for the accounts that a manual journal refuses and the search by `Narration`.
- **Xero scopes.** Scopes, Xero Developer, https://developer.xero.com/documentation/guides/oauth2/scopes/. Checked 22
  December 2026. Used in Ref 9.12 for separate permissions.
- **Xero tokens.** Token types, Xero Developer, https://developer.xero.com/documentation/guides/oauth2/token-types/.
  Checked 22 December 2026. Used in Ref 9.11 and Ref 9.12 for how long tokens last and the 30 minutes for the older
  one.
- **Xero tracking.** Accounting API Tracking Categories, Xero Developer,
  https://developer.xero.com/documentation/api/accounting/trackingcategories. Checked 22 December 2026. Used in Ref
  9.12 for the number of categories and options.

## Ref 17. Index of ids

Most ids that this file uses, with the places where the plan, this file and the acceptance tests mention them. Names
that begin with `ADR`, `AL`, `WP`, `PR`, `REQ`, `FRC` or `E3`, and those in square brackets, are not listed. Search
for them directly.

| Id             | Plan                                                    | Here                                                  | Tests                                                                   |
| -------------- | ------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------- |
| `A2`           | §3.4(5), §5, §9.1, §9.4                                 | Ref 4.4, Ref 4.5                                      |                                                                         |
| `A3`           | §5, Stage 1A-α, §9.1, §9.3                              | Ref 5.3                                               |                                                                         |
| `A4`           | §3.4(5), §5, §9.1, §9.4                                 | Ref 4.3, Ref 4.8                                      |                                                                         |
| `A7a`          | §3.4(5), §5, Stage 2A-1                                 | Ref 4.13                                              |                                                                         |
| `A7b`          | §3.4(5), §5                                             | Ref 4.12                                              |                                                                         |
| `A8`           | §3.4(6), §3.5(2), §5, §6.0, Stage 0b, §9.1, …           | Ref 2.14                                              | Eve                                                                     |
| `A10`          | §3.1, §5, Stage 1A, §9.1                                | Ref 3.1                                               |                                                                         |
| `AG-02`        | §3.4(6), Stage 2B-5, §9.4                               | Ref 4.8                                               | BA-18                                                                   |
| `AG-03`        | §3.4(6), Build Acceptance                               | Ref 3.8, Ref 4.11                                     | Agent actions, Conflicting evidence                                     |
| `AG-04`        | §3.4(6), Build Acceptance                               | Ref 3.4, Ref 3.8, Ref 4.6, Ref 4.11                   | Agent actions                                                           |
| `AG-05`        | §3.4(6), Build Acceptance                               | Ref 4.7                                               | Agent actions                                                           |
| `AG-06`        | §3.4(6), Stage 2B-1, Build Acceptance                   | Ref 4.9, Ref 12.4                                     | BA-03, BA-07, BA-08, BA-15, Agent actions                               |
| `AG-07`        | §3.4(6), Build Acceptance                               | Ref 4.6, Ref 4.7, Ref 9.6                             | BA-15, Agent actions                                                    |
| `AG-08`        | §3.1, §3.4(6), §3.5(3), §3.6(2), Stage 1A, §9.4         | Ref 4.1, Ref 4.9, Ref 4.14, Ref 7.12, Ref 8.11        | BA-15, AI recovery                                                      |
| `AG-10`        | §3.4(6), §3.7(3), Stage 2B-5                            | Ref 4.2, Ref 12.9                                     | BA-07, BA-15, Conflicting evidence                                      |
| `AO-1`         | §3.4(6), Stage 1A, Stage 2A-1, Build Acceptance         | Ref 4.14, Ref 8.11                                    | AI recovery                                                             |
| `B-1`          | §9.2                                                    | Ref 8.8                                               |                                                                         |
| `B-2`          | §3.5(1), §9.3                                           | Ref 5.9                                               |                                                                         |
| `B-3`          | §3.5(3), §9.3                                           | Ref 6.9, Ref 7.13                                     |                                                                         |
| `BA-01`        | §1, Build Acceptance, §8.2                              | Ref 9.1, Ref 9.6, Ref 10.6                            | How to judge a run, BA-01, Completion decision                          |
| `BA-02`        | §1, Build Acceptance, §8.2                              | Ref 10.4                                              | How to judge a run, BA-02, Completion decision                          |
| `BA-04`        | §1, Build Acceptance, §8.2                              | Ref 10.4                                              | How to judge a run, BA-04, Completion decision                          |
| `BA-05`        | §1, Build Acceptance, §8.2                              | Ref 8.3, Ref 8.5, Ref 8.6                             | How to judge a run, BA-05, Completion decision                          |
| `BA-06`        | §1, Build Acceptance, §8.2                              | Ref 5.7                                               | How to judge a run, BA-06, Completion decision                          |
| `BA-08`        | §1, Build Acceptance, §8.2                              | Ref 12.4                                              | How to judge a run, BA-08, Completion decision                          |
| `BA-09`        | §1, Build Acceptance, §8.2                              | Ref 8.10                                              | How to judge a run, BA-09, Completion decision                          |
| `BA-11`        | §1, Build Acceptance, §8.2                              | Ref 10.2                                              | How to judge a run, BA-11, BA-13, Completion decision                   |
| `BA-12`        | §1, Build Acceptance, §8.2                              | Ref 10.8                                              | How to judge a run, BA-12, Completion decision                          |
| `BA-14`        | §1, Build Acceptance, §8.2                              | Ref 9.8, Ref 9.9, Ref 9.10                            | How to judge a run, BA-14, Completion decision                          |
| `BA-15`        | §1, Build Acceptance, §8.2                              | Ref 4.10, Ref 4.14                                    | How to judge a run, BA-15, Completion decision                          |
| `BA-17`        | §1, Build Acceptance, §8.2                              | Ref 13.1, Ref 13.3, Ref 13.4                          | How to judge a run, BA-17, Completion decision                          |
| `BD-01`        | Stage 1B, §9.1                                          | Ref 12.6                                              |                                                                         |
| `BD-02`        | §3.6(1), Stage 0e, §9.2                                 | Ref 8.7, Ref 8.8                                      | Financial evidence                                                      |
| `BD-06`        | §9.5                                                    | Ref 13.6                                              |                                                                         |
| `BD-07`        | §9.5                                                    | Ref 7.3, Ref 7.4                                      |                                                                         |
| `BD-08`        | §3.5(1), §9.3                                           | Ref 5.3, Ref 5.6                                      |                                                                         |
| `BD-09`        | §9.3                                                    | Ref 5.3                                               |                                                                         |
| `BD-10`        | §3.5(3), §9.3                                           | Ref 6.3, Ref 6.5, Ref 6.8                             | File discovery, Support retirement                                      |
| `BD-12`        | §3.4(6), §3.5(1), §3.6(2), Stage 1A-β, Stage 2A-1, §9.2 | Ref 5.9, Ref 5.11, Ref 6.5                            | BA-09, Seal recovery, Care stewardship                                  |
| `BD-13`        | §3.7(1), Stage 1B, §9.1                                 | Ref 12.2, Ref 12.4                                    |                                                                         |
| `BD-14`        | §3.4(5), Stage 2B-1, §9.4                               | Ref 4.4, Ref 4.5                                      | Agent actions                                                           |
| `BD-15`        | Stage 2B-1, §9.4                                        | Ref 4.8                                               |                                                                         |
| `BD-16`        | §3.4(6), §3.6(2), §9.2                                  | Ref 8.10                                              |                                                                         |
| `BD-21`        | Stage 2B-3, §9.5                                        | Ref 13.2, Ref 13.3                                    |                                                                         |
| `BD-23`        | §9.1                                                    | Ref 3.3                                               |                                                                         |
| `BD-26`        | §3.5(1), §3.5(3), Stage 1A-β, Stage 1A-γ, §9.3          | Ref 5.9, Ref 5.11, Ref 6.3, Ref 6.5                   | File discovery                                                          |
| `BD-27`        | §3.5(3)                                                 | Ref 6.2, Ref 6.4                                      | Seal recovery                                                           |
| `BD-28`        | Stage 2B-1, §9.4                                        | Ref 4.5                                               |                                                                         |
| `BD-30`        | §9.4                                                    | Ref 3.3, Ref 4.2                                      |                                                                         |
| `BD-31`        | §1, §3.6(4.6), Stage 2A-2, §9.1, §9A                    | Ref 11.2, Ref 11.7                                    | BA-13                                                                   |
| `BD-32`        | §3.6(3), Stage 2A-2, §9.6, §9A                          | Ref 9.1                                               |                                                                         |
| `BK-01`        | §3.6(3)                                                 | Ref 9.1                                               |                                                                         |
| `BK-02`        | §3.6(3), §8.2                                           | Ref 9.1                                               |                                                                         |
| `BK-03`        | §3.6(3)                                                 | Ref 9.1                                               |                                                                         |
| `BK-04`        | §3.6(3)                                                 | Ref 9.1                                               |                                                                         |
| `BK-05`        | §3.6(3)                                                 | Ref 9.1, Ref 9.9                                      | BA-14                                                                   |
| `BK-06`        | §3.6(3)                                                 | Ref 9.1, Ref 9.2                                      |                                                                         |
| `BK-07`        | §3.6(3)                                                 | Ref 9.1, Ref 9.2                                      |                                                                         |
| `BK-08`        | §3.6(3)                                                 | Ref 9.1, Ref 9.2                                      |                                                                         |
| `BK-09`        | §3.6(3)                                                 | Ref 9.1, Ref 9.2, Ref 9.3                             |                                                                         |
| `BK-10`        | §3.6(3)                                                 | Ref 9.5                                               |                                                                         |
| `BK-11`        | §3.6(3), Stage 2A-2                                     | Ref 9.5, Ref 9.12                                     |                                                                         |
| `BK-12`        | §3.6(3)                                                 | Ref 9.5                                               |                                                                         |
| `BK-13`        | §3.6(3), §3.6(4.7)                                      | Ref 9.5                                               |                                                                         |
| `BK-14`        | §3.6(3)                                                 | Ref 9.5                                               |                                                                         |
| `BK-15`        | §3.6(3)                                                 | Ref 9.7                                               |                                                                         |
| `BK-16`        | §3.6(3)                                                 | Ref 9.7                                               |                                                                         |
| `BK-17`        | §3.6(3)                                                 | Ref 9.7                                               |                                                                         |
| `BK-18`        | §3.6(3)                                                 | Ref 9.7                                               |                                                                         |
| `BK-26`        | §3.6(2)                                                 | Ref 8.9                                               | BA-09                                                                   |
| `BK-27`        | §3.6                                                    | Ref 7.2, Ref 9.1                                      |                                                                         |
| `BK-28`        | §3.6, §3.6(1)                                           | Ref 8.2, Ref 9.5                                      |                                                                         |
| `BK-31`        | §3.6(3), §3.6(4.6)                                      | Ref 11.7, Ref 11.8                                    |                                                                         |
| `BK-32`        | §3.6(3), §3.6(4.7), §9.7                                | Ref 11.8, Ref 11.11                                   |                                                                         |
| `BK-33`        | §3.6(4.9)                                               | Ref 11.13                                             |                                                                         |
| `BK-34`        | §3.6(3), Stage 2A-2, §8.2, §9.6, §9.7                   | Ref 9.4, Ref 9.9                                      | BA-14                                                                   |
| `BK-35`        | §3.6(3), §9.7                                           | Ref 9.4                                               |                                                                         |
| `BK-36`        | §3.6(3), §9.7                                           | Ref 9.2, Ref 9.4                                      | BA-14                                                                   |
| `BK-37`        | §3.6(3), Stage 2A-2                                     | Ref 9.2                                               |                                                                         |
| `BK-38`        | §3.6(3)                                                 | Ref 9.2, Ref 9.8                                      | BA-14                                                                   |
| `BK-39`        | §3.6(3)                                                 | Ref 9.2                                               |                                                                         |
| `BK-40`        | §1A.1, §3.6(3), Stage 2A-2, Stage 2B-3                  | Ref 9.2, Ref 9.3, Ref 9.10, Ref 13.1                  | BA-14                                                                   |
| `BK-41`        | §3.5(3), §3.6(3), §8.2                                  | Ref 7.14, Ref 9.11                                    |                                                                         |
| `BK-42`        | §3.6(3), Stage 2A-2, Stage 2B-3, §9.6                   | Ref 9.10, Ref 13.4                                    | BA-17, Billing continuity                                               |
| `BK-43`        | §3.6(3), Stage 2A-2                                     | Ref 9.2                                               |                                                                         |
| `BS-05`        | Top of the plan, §1A.2, Build Acceptance                | Ref 2.5                                               | Test target                                                             |
| `CNS-09`       | §1A.7, §9A                                              | Ref 2.11                                              |                                                                         |
| `E2`           | §1, §3.4(6), §6, Stage 2B-3, Stage 2B-4a, §8.2          | Ref 13.5                                              | Portability and self-host                                               |
| `E4`           | §1, §6, Stage 2B-3, §8.2, §9A                           | Ref 13.6                                              | Portability and self-host                                               |
| `E5`           | §1, §1A.5, §6, Stage 2B-3, §8.2, §9A                    | Ref 13.2, Ref 13.3                                    | BA-17                                                                   |
| `EMP-01`       | §4, §8.1                                                | Ref 10.2, Ref 14.6                                    |                                                                         |
| `EMP-02`       | §4                                                      | Ref 14.6                                              |                                                                         |
| `EMP-03`       | §4                                                      | Ref 14.6                                              |                                                                         |
| `EMP-04`       | §4                                                      | Ref 14.6                                              |                                                                         |
| `EMP-05`       | §4                                                      | Ref 14.6                                              |                                                                         |
| `EMP-06`       | §3.3, §4                                                | Ref 14.6, Ref 15.2                                    |                                                                         |
| `EMP-07`       | §4                                                      | Ref 14.6                                              |                                                                         |
| `EMP-08`       | §4                                                      | Ref 14.6                                              |                                                                         |
| `EMP-09`       | §4                                                      | Ref 14.6                                              |                                                                         |
| `EMP-10`       | §4                                                      | Ref 14.6                                              |                                                                         |
| `EMP-11`       | §4                                                      | Ref 14.6                                              |                                                                         |
| `EMP-12`       | §4                                                      | Ref 14.6                                              |                                                                         |
| `EMP-13`       | §4                                                      | Ref 14.6                                              |                                                                         |
| `EMP-14`       | §4                                                      | Ref 14.6                                              |                                                                         |
| `FD-ACCT-01`   | §3.6(4.1), §9.6                                         | Ref 15.1                                              |                                                                         |
| `FD-ACCT-02`   | §3.6(4.9), §9.6                                         | Ref 11.12                                             |                                                                         |
| `FD-ACCT-09`   | §3.6(4.1), §9.6, §9A                                    | Ref 15.1                                              |                                                                         |
| `FD-ACCT-11`   | §3.6(4.3), §9.2                                         | Ref 8.2                                               |                                                                         |
| `FD-ACCT-13`   | §3.6(4.9), §9.6                                         | Ref 2.2                                               |                                                                         |
| `FD-AUTH-01`   | §1A.7, §9.4                                             | Ref 4.2                                               |                                                                         |
| `FD-AUTH-03`   | §3.6(4.1), §3.6(4.9), §9.4, §9.6                        | Ref 15.1                                              |                                                                         |
| `FD-HOST-03`   | §3.5(2), §9.5                                           | Ref 5.10                                              |                                                                         |
| `FD-SCOPE-02`  | Stage 2B-4a, §9.1                                       | Ref 13.7                                              |                                                                         |
| `FD-TRIAGE-01` | §1A.7, §3.5(4), §8.2, §9.3                              | Ref 6.13, Ref 15.2                                    |                                                                         |
| `FD-WORM-01`   | §3.5(3), Stage 1A, §9.5                                 | Ref 7.3, Ref 7.4                                      |                                                                         |
| `GL-002`       | §3.6(4.1), §9A                                          | Ref 10.9                                              |                                                                         |
| `GL-003`       | §3.6(4.1), §5                                           | Ref 10.9                                              |                                                                         |
| `GL-004`       | §2.3, §3.6(4.1), §9.6                                   | Ref 11.1, Ref 11.15, Ref 15, Ref 15.1                 |                                                                         |
| `GL-005`       | §3.6(4.1), §9.6                                         | Ref 2.4                                               |                                                                         |
| `GL-006`       | §3.6(4.2)                                               | Ref 10.1                                              |                                                                         |
| `GL-007`       | §3.6(4.2), §9.7                                         | Ref 10.1, Ref 10.3                                    |                                                                         |
| `GL-008`       | §3.6(4.2)                                               | Ref 10.1, Ref 10.2                                    | BA-12                                                                   |
| `GL-009`       | §3.6(4.2)                                               | Ref 10.1, Ref 10.2                                    | BA-12                                                                   |
| `GL-010`       | §3.6(4.2)                                               | Ref 10.1, Ref 10.2, Ref 10.4                          |                                                                         |
| `GL-011`       | §3.6(4.2)                                               | Ref 10.1, Ref 10.2, Ref 10.6                          |                                                                         |
| `GL-012`       | §3.6(4.2)                                               | Ref 10.1, Ref 10.2                                    |                                                                         |
| `GL-013`       | §3.6(4.2)                                               | Ref 10.1, Ref 10.2                                    |                                                                         |
| `GL-014`       | §3.6(4.7)                                               | Ref 10.1, Ref 10.2, Ref 10.8                          |                                                                         |
| `GL-015`       | §3.6(4.2)                                               | Ref 10.1, Ref 10.2                                    |                                                                         |
| `GL-016`       | §3.6(4.2)                                               | Ref 10.1, Ref 10.2                                    |                                                                         |
| `GL-017`       | §3.6(4.6)                                               | Ref 11.7                                              |                                                                         |
| `GL-018`       | §3.6(4.6)                                               | Ref 11.7                                              |                                                                         |
| `GL-019`       | §3.6(4.6)                                               | Ref 10.2, Ref 11.7, Ref 11.8                          | Close and posting                                                       |
| `GL-020`       | §3.6(4.6), §9A                                          | Ref 10.10, Ref 11.7                                   | BA-11, Close and posting                                                |
| `GL-021`       | §3.6(4.7)                                               | Ref 10.8, Ref 11.8                                    | BA-10                                                                   |
| `GL-022`       | §3.6(4.7), §5, §9.7                                     | Ref 10.8, Ref 11.8                                    | BA-10, BA-13, Close and posting                                         |
| `GL-023`       | §3.6(4.6)                                               | Ref 11.8                                              | BA-13                                                                   |
| `GL-040`       | §3.6(4.3)                                               | Ref 10.1                                              |                                                                         |
| `GL-041`       | §3.6(4.3)                                               | Ref 10.1                                              |                                                                         |
| `GL-042`       | §3.6(4.3)                                               | Ref 10.1, Ref 10.5, Ref 10.6                          | BA-11                                                                   |
| `GL-043`       | §3.6(4.3)                                               | Ref 10.1, Ref 10.5                                    | BA-11                                                                   |
| `GL-044`       | §3.6(4.3), §9.7                                         | Ref 10.5                                              | BA-11                                                                   |
| `GL-045`       | §3.6(4.3)                                               | Ref 10.5                                              | BA-11                                                                   |
| `GL-046`       | §3.6(4.3), §9.7                                         | Ref 10.5, Ref 10.10                                   |                                                                         |
| `GL-047`       | §3.6(4.3)                                               | Ref 10.5                                              | BA-13                                                                   |
| `GL-048`       | §3.6(4.3), §9.7                                         | Ref 10.5                                              |                                                                         |
| `GL-050`       | §3.6(4.3), §9.7                                         | Ref 10.4                                              |                                                                         |
| `GL-051`       | §3.6(4.3), §9.7                                         | Ref 10.4                                              |                                                                         |
| `GL-052`       | §3.6(4.4), §9.7, §9A                                    | Ref 10.4, Ref 10.10                                   | BA-04, BA-10                                                            |
| `GL-053`       | §3.6(4.3), §9.7                                         | Ref 10.4, Ref 10.5                                    |                                                                         |
| `GL-054`       | §3.6(4.3), §9.7                                         | Ref 10.5                                              | BA-13                                                                   |
| `GL-055`       | §3.6(4.3), §9.7                                         | Ref 10.6, Ref 10.10                                   | BA-01                                                                   |
| `GL-056`       | §3.6(4.3), §9.7                                         | Ref 10.6                                              |                                                                         |
| `GL-058`       | §3.6(4.5), §5, §9.7                                     | Ref 10.7                                              |                                                                         |
| `GL-061`       | §3.6(4.5)                                               | Ref 11.6                                              |                                                                         |
| `GL-062`       | §3.6(4.5), §9.7                                         | Ref 10.8                                              |                                                                         |
| `GL-063`       | §3.6(4.5), §9.7                                         | Ref 10.8                                              | BA-12                                                                   |
| `GL-064`       | §3.6(4.5), §9.7                                         | Ref 10.8                                              | BA-12, BA-13, Native payables and tax withholding                       |
| `GL-065`       | §3.6(4.5), Build Acceptance, §9.6, §9.7                 | Ref 10.8                                              | BA-14                                                                   |
| `GL-067`       | §3.6(4.3), §9.7                                         | Ref 10.5                                              |                                                                         |
| `GL-068`       | §3.6(4.3), §9.7                                         | Ref 10.6, Ref 10.10                                   |                                                                         |
| `GL-069`       | §3.6(4.5), §9.7                                         | Ref 10.8                                              | BA-12                                                                   |
| `GL-073`       | §3.6(4.2)                                               | Ref 11.2, Ref 11.3                                    |                                                                         |
| `GL-074`       | §3.6(4.6)                                               | Ref 11.1, Ref 11.2                                    |                                                                         |
| `GL-075`       | §3.6(4.2), §3.6(4.6)                                    | Ref 10.1, Ref 10.6, Ref 11.2                          | BA-10                                                                   |
| `GL-076`       | §3.6(4.6), §5                                           | Ref 11.1, Ref 11.2                                    | BA-10                                                                   |
| `GL-077`       | §3.6(4.6), §9.1, §9.7                                   | Ref 11.1, Ref 11.2                                    | BA-10, BA-13                                                            |
| `GL-078`       | §3.6(4.5), §5                                           | Ref 11.3, Ref 11.4                                    | Native payables and tax withholding                                     |
| `GL-079`       | §3.6(4.5), §5, §9.7                                     | Ref 11.5                                              | BA-10                                                                   |
| `GL-080`       | §3.6(4.5)                                               | Ref 11.4                                              | BA-18, Native payables and tax withholding                              |
| `GL-081`       | §3.6(4.2), §9.7                                         | Ref 10.6                                              |                                                                         |
| `GL-082`       | §3.6(4.5), §9.7                                         | Ref 11.6                                              | Allocation and budget                                                   |
| `GL-083`       | §3.6(4.5), §5, §9.7                                     | Ref 10.7                                              | BA-13, Close and posting                                                |
| `GL-084`       | §3.6(4.5)                                               | Ref 11.6                                              | Allocation and budget                                                   |
| `GL-087`       | §3.6(4.2), §3.6(4.7)                                    | Ref 10.4                                              | BA-02                                                                   |
| `GL-088`       | §3.6(4.2)                                               | Ref 10.4                                              |                                                                         |
| `GL-089`       | §3.6(4.2), §9.7                                         | Ref 10.7                                              |                                                                         |
| `GL-091`       | §3.6(4.5), §9.7                                         | Ref 10.6                                              | BA-09                                                                   |
| `GL-110`       | §3.6(4.8)                                               | Ref 11.9, Ref 11.10                                   |                                                                         |
| `GL-111`       | §3.6(4.8)                                               | Ref 11.9, Ref 11.10                                   |                                                                         |
| `GL-112`       | §3.6(4.8), §9.7                                         | Ref 11.9, Ref 11.10                                   | BA-13                                                                   |
| `GL-113`       | §3.6(4.5), §3.6(4.8)                                    | Ref 11.3, Ref 11.9, Ref 11.10                         | Native payables and tax withholding                                     |
| `GL-114`       | §3.6(4.8), §9.7                                         | Ref 11.11                                             |                                                                         |
| `GL-115`       | §3.6(4.8)                                               | Ref 11.11                                             | BA-13                                                                   |
| `GL-116`       | §3.6(4.8)                                               | Ref 11.11                                             | BA-13                                                                   |
| `GL-117`       | §3.6(4.8)                                               | Ref 11.11                                             |                                                                         |
| `GL-118`       | §3.6(4.8), §9.7                                         | Ref 11.11                                             | BA-13                                                                   |
| `GL-119`       | §3.6(4.8)                                               | Ref 11.15                                             |                                                                         |
| `GL-120`       | §3.6(4.8)                                               | Ref 11.15                                             |                                                                         |
| `GL-121`       | §3.6(4.8)                                               | Ref 11.15                                             |                                                                         |
| `GL-122`       | §3.6(4.8)                                               | Ref 11.15                                             |                                                                         |
| `GL-123`       | §3.6(4.8)                                               | Ref 11.15                                             |                                                                         |
| `GL-124`       | §3.6(4.8)                                               | Ref 11.15                                             | BA-05                                                                   |
| `GL-125`       | §3.6(4.5), §3.6(4.8)                                    | Ref 11.4, Ref 11.15                                   | BA-12, BA-14                                                            |
| `GL-126`       | §1A.6, §3.6(4.8), Stage 2B-3                            | Ref 11.4, Ref 11.15                                   | BA-18, Native payables and tax withholding                              |
| `GL-135`       | §3.6(4.9), Stage 2A-2                                   | Ref 11.12                                             |                                                                         |
| `GL-136`       | §3.4(6), §3.6(4.9), Stage 2A-2                          | Ref 11.12                                             |                                                                         |
| `GL-137`       | §3.4(6), §3.6(4.9), Stage 2A-2                          | Ref 11.12                                             | BA-14                                                                   |
| `GL-138`       | §3.4(6), §3.6(4.9), Stage 2A-2                          | Ref 11.12                                             | BA-11                                                                   |
| `GL-139`       | §3.6(4.9)                                               | Ref 11.12                                             |                                                                         |
| `GL-140`       | §3.6(4.9)                                               | Ref 11.12                                             | BA-11                                                                   |
| `GL-141`       | §3.6(4.9), §9.6, §9.7                                   | Ref 11.12                                             | BA-11, Native payables and tax withholding                              |
| `GL-142`       | §3.6(4.9), §9.6                                         | Ref 11.12                                             |                                                                         |
| `GL-143`       | §3.6(4.9)                                               | Ref 11.12                                             |                                                                         |
| `GL-144`       | §3.6(4.9)                                               | Ref 11.12                                             |                                                                         |
| `GL-145`       | §3.6(4.9)                                               | Ref 11.12                                             |                                                                         |
| `GL-146`       | §3.6(4.9)                                               | Ref 11.12                                             |                                                                         |
| `GL-147`       | §3.6(4.9)                                               | Ref 11.12                                             |                                                                         |
| `GL-151`       | §3.6(4.9)                                               | Ref 11.15                                             |                                                                         |
| `GL-152`       | §3.6(4.9)                                               | Ref 11.15                                             |                                                                         |
| `GL-153`       | §3.6(4.9)                                               | Ref 11.12                                             |                                                                         |
| `GL-154`       | §3.4(6), §3.6(4.9)                                      | Ref 11.12                                             |                                                                         |
| `GL-155`       | §3.6(4.9), §8.2                                         | Ref 7.14, Ref 11.13                                   | Books recovery                                                          |
| `GL-156`       | §3.6(4.9)                                               | Ref 7.14, Ref 11.13                                   | Books recovery                                                          |
| `GL-157`       | §3.6(4.9)                                               | Ref 7.14, Ref 11.13                                   | Books recovery                                                          |
| `GL-158`       | §3.6(4.9), §8.2                                         | Ref 7.14, Ref 11.13                                   | Books recovery                                                          |
| `GL-159`       | §3.6(4.9)                                               | Ref 7.14, Ref 11.13                                   | Books recovery                                                          |
| `GL-160`       | §3.5(3), §3.6(4.9), Stage 2A-2                          | Ref 7.14, Ref 11.13                                   | Books recovery                                                          |
| `GL-161`       | §3.6(4.9), Stage 2A-2                                   | Ref 7.14, Ref 11.13                                   | Books recovery                                                          |
| `GL-162`       | §3.6(4.9), Stage 2A-2                                   | Ref 7.14, Ref 11.13                                   | Books recovery                                                          |
| `GL-163`       | §3.6(4.9), Stage 2A-2                                   | Ref 7.14, Ref 11.13                                   | Books recovery                                                          |
| `GL-164`       | §3.5(3), §3.6(4.9), Stage 2A-2, §8.2                    | Ref 7.14, Ref 11.13                                   | Books recovery                                                          |
| `GL-167`       | §3.6(4.9)                                               | Ref 11.14                                             |                                                                         |
| `GL-168`       | §3.6(4.9)                                               | Ref 11.14                                             |                                                                         |
| `GL-169`       | §3.6(4.9)                                               | Ref 11.14                                             |                                                                         |
| `GL-170`       | §3.6(4.9)                                               | Ref 11.14                                             |                                                                         |
| `GL-171`       | §3.6(4.9)                                               | Ref 11.14                                             |                                                                         |
| `GL-172`       | §3.6(4.9), §7, §8.2                                     | Ref 11.14                                             |                                                                         |
| `GL-173`       | §3.6(4.9)                                               | Ref 11.14                                             |                                                                         |
| `GL-174`       | §3.6(4.9), §6                                           | Ref 11.14                                             |                                                                         |
| `GL-175`       | §3.6(4.9)                                               | Ref 11.14                                             |                                                                         |
| `GL-176`       | §3.6(4.9)                                               | Ref 11.14                                             |                                                                         |
| `GL-177`       | §3.6(4.9)                                               | Ref 11.14                                             |                                                                         |
| `GL-178`       | §3.6(4.9), §8.2                                         | Ref 11.14                                             | BA-01                                                                   |
| `GL-179`       | §3.6(4.9)                                               | Ref 11.14                                             | BA-11, Close and posting                                                |
| `GL-180`       | §3.6(4.9), §9.6                                         | Ref 11.14                                             |                                                                         |
| `GL-181`       | §3.6(4.9), Stage 2A-2                                   | Ref 11.13                                             |                                                                         |
| `OT-01`        | §3.1, §5                                                | Ref 3.2                                               |                                                                         |
| `OT-02`        | §3.1                                                    | Ref 3.2                                               |                                                                         |
| `OT-03`        | §3.1                                                    | Ref 3.2                                               |                                                                         |
| `OT-04`        | §3.1                                                    | Ref 3.3                                               |                                                                         |
| `OT-06`        | §3.1                                                    | Ref 3.4, Ref 4.11                                     |                                                                         |
| `OT-07`        | §3.1                                                    | Ref 3.7                                               |                                                                         |
| `OT-08`        | §3.1                                                    | Ref 3.1                                               |                                                                         |
| `OT-09`        | §3.1, Stage 2B-1                                        | Ref 3.3, Ref 3.8                                      |                                                                         |
| `OT-10`        | §3.1, Stage 1A, Stage 1B, §8.2                          | Ref 3.6                                               | BA-06, Agent actions                                                    |
| `OT-11`        | §3.1, Stage 2B-5, §8.2                                  | Ref 3.6, Ref 4.3                                      | Conflicting evidence                                                    |
| `OT-12`        | §1A.7, §3.1                                             | Ref 3.5, Ref 3.9                                      |                                                                         |
| `PB-1`         | §3.6(1), §9.2, §9A                                      | Ref 8.6                                               |                                                                         |
| `PQ-01`        | §9.2, §9.5, §9A                                         | Ref 8.7                                               |                                                                         |
| `PQ-03`        | §9.2, §9A                                               | Ref 8.6                                               |                                                                         |
| `PQ-04`        | §9.7, §9A                                               | Ref 10.10                                             |                                                                         |
| `PQ-08`        | §3.5(3), §9.3, §9A                                      | Ref 7.13                                              |                                                                         |
| `PQ-09`        | Stage 1A-γ, §9.3, §9A                                   | Ref 5.11                                              |                                                                         |
| `PQ-10`        | §8.2, §9.4, §9.5, §9A                                   | Ref 7.4                                               |                                                                         |
| `PQ-11`        | §3.6(2), §9.4, §9.5, §9A                                | Ref 13.6                                              |                                                                         |
| `PQ-14`        | §8.2, §9A                                               | Ref 14.5                                              |                                                                         |
| `PQ-17`        | §9.6, §9A                                               | Ref 15.1                                              |                                                                         |
| `PW-01`        | §1A.6, §3.4(6), §3.6(4.2), §3.6(4.4), §6, Stage 2A-2    | Ref 10.1, Ref 10.4                                    | BA-10                                                                   |
| `PW-03`        | §1A.6, §6.0                                             | Ref 2.6                                               |                                                                         |
| `R4`           | Stage 0a                                                | Ref 13.6                                              |                                                                         |
| `SR-16`        | §3.6(4.9), §7                                           | Ref 11.12                                             |                                                                         |
| `T01`          | §2.3, Stage 0d, §8.2                                    | Ref 2.12                                              |                                                                         |
| `T03`          | §2.3                                                    | Ref 2.7                                               |                                                                         |
| `T04`          | §2.3                                                    | Ref 2.3, Ref 2.9                                      |                                                                         |
| `T07`          | §2.3                                                    | Ref 2.8                                               |                                                                         |
| `TS-01`        | §1A.5, §3.5(3), §6                                      | Ref 7.4, Ref 14.1                                     |                                                                         |
| `TS-02`        | §1A.5                                                   | Ref 7.1, Ref 14.1, Ref 14.3                           |                                                                         |
| `TS-03`        | §1A.5, §3.4(5), §6, §9A                                 | Ref 4.3, Ref 4.15, Ref 14.1                           |                                                                         |
| `TS-04`        | §1A.5, Stage 1A                                         | Ref 7.5, Ref 14.1                                     |                                                                         |
| `TS-05`        | §1A.5, §3.5(3), §6, §9A                                 | Ref 7.6, Ref 7.9, Ref 14.1                            | Care files                                                              |
| `TS-06`        | §1A.5                                                   | Ref 13.2, Ref 14.1                                    |                                                                         |
| `TS-07`        | §1A.5, §3.7(2)                                          | Ref 6.14, Ref 14.1                                    | BA-07, Care mail                                                        |
| `TS-08`        | §1A.5                                                   | Ref 14.1                                              |                                                                         |
| `TS-09`        | §1A.5                                                   | Ref 14.1                                              |                                                                         |
| `TS-10`        | §1A.5, §3.6(4.2)                                        | Ref 14.1                                              | BA-10                                                                   |
| `TS-11`        | §1A.5                                                   | Ref 14.1                                              |                                                                         |
| `TS-12`        | §1A.5, §8.2                                             | Ref 14.1, Ref 14.5                                    | BA-16                                                                   |
| `UC12`         | §1, §1A.6, §3.4, §6.0, Stage 2B-1                       | Ref 2.6                                               | BA-03                                                                   |
| `UC14`         | §1, §3.4, §3.6(2), Stage 2B-5, §9.1, §9.2               | Ref 8.10                                              | BA-09                                                                   |
| `UC17`         | §1, §1A.7, §3.4(6), §3.7(3), Stage 1B, Stage 2B-5, …    | Ref 12.9                                              |                                                                         |
| `UC20`         | §1, §3.6(4.5), §3.6(4.9), §5, Stage 2A-2                | Ref 10.8                                              | BA-12                                                                   |
| `VAL-00B`      | Stage 0a, §8.2                                          | Ref 13.6                                              |                                                                         |
| `VAL-00C`      | §3.5(3), §6, Stage 1A-β, Stage 2B-2, §8.2               | Ref 2.8, Ref 6.11, Ref 14.2, Ref 14.3                 | BA-06, Care files, Care mail, Support airlock                           |
| `VAL-00D`      | §3.4(1), §3.6(1), Stage 0e, §8.2                        | Ref 2.7, Ref 4.9, Ref 8.1, Ref 8.3, Ref 8.4, Ref 14.6 | BA-02, BA-04, BA-05, Financial evidence                                 |
| `VAL-00A-S0`   | Stage 0d, §8.2                                          | Ref 2.12                                              |                                                                         |
| `VAL-00A-S1`   | §3.5(1), Stage 1A-α, §8.2                               | Ref 2.9, Ref 5.4, Ref 5.7, Ref 14.3, Ref 14.4         | Care files                                                              |
| `VAL-00E-S1A`  | §3.5(2), Stage 1A-α, §8.2                               | Ref 5.10                                              |                                                                         |
| `VAL-00E-S2B1` | §3.4(1), Stage 2B-1, §8.2                               | Ref 4.9, Ref 14.2                                     | BA-02                                                                   |
| `VAL-01`       | Stage 3, §8.2                                           | Ref 14.6, Ref 15.2                                    |                                                                         |
| `VAL-02`       | §3.4(4), §8.2                                           | Ref 14.6, Ref 15.2                                    |                                                                         |
| `VAL-05`       | §3.4(6), Stage 2B-1, Stage 2B-5, §8.2                   | Ref 4.6                                               | Agent actions                                                           |
| `VAL-06`       | Stage 2B-5, §8.1, §8.2                                  | Ref 2.11, Ref 4.2, Ref 4.12, Ref 14.2                 | BA-15                                                                   |
| `VAL-08`       | §3.3, §8.2                                              | Ref 14.6, Ref 15.2                                    |                                                                         |
| `VAL-09`       | §3.3, §8.2                                              | Ref 15.2                                              |                                                                         |
| `VAL-10`       | §3.3, §8.2                                              | Ref 15.2                                              |                                                                         |
| `VAL-11a`      | Stage 2B-1, Stage 2B-4a, §8.1, §8.2, §9A                | Ref 4.12, Ref 14.5                                    | BA-16                                                                   |
| `VAL-11b`      | §1A.5, Stage 2B-2, Stage 2B-4a, §8.1, §8.2, §9A         | Ref 2.10, Ref 6.14, Ref 14.5                          | BA-16                                                                   |
| `VAL-11-1Ab`   | §3.5(3), Stage 1A-β, §8.2, §9A                          | Ref 6.8, Ref 6.12, Ref 14.5                           |                                                                         |
| `VAL-12`       | Stage 2B-3, §8.2, §9A                                   | Ref 13.5                                              | Disposal proof, Financial restore continuity, Portability and self-host |
| `VAL-13`       | Stage 2B-5, Stage 2B-4b, §8.1, §8.2, §9A                | Ref 4.12                                              | BA-15                                                                   |
| `VAL-15`       | §8.2                                                    | Ref 15.2                                              |                                                                         |
| `VAL-16a`      | Stage 2A-2, §8.2                                        | Ref 11.7, Ref 11.14                                   |                                                                         |
| `VAL-16c`      | §3.6(3), §3.6(4.9), Stage 2A-2, §8.2, §9.6, §9A         | Ref 11.11                                             |                                                                         |
| `VAL-16f`      | §3.6(4.9), Stage 2A-2, §8.2, §9A                        | Ref 7.14, Ref 11.13, Ref 11.14                        | Books recovery                                                          |
| `VAL-17`       | §8.2                                                    | Ref 3.6, Ref 14.6                                     |                                                                         |
| `VAL-18a`      | §3.1, §3.4(6), §3.5, Stage 2B-1, §8.2                   | Ref 3.6, Ref 3.7, Ref 4.11, Ref 14.3, Ref 14.4        | BA-06                                                                   |
| `VAL-18b`      | §3.1, Stage 2B-1, §8.2                                  | Ref 3.4, Ref 4.7                                      |                                                                         |
| `VAL-18c`      | §3.7(1), Stage 1B, §8.2                                 | Ref 2.10, Ref 12.1, Ref 12.2                          | BA-08                                                                   |
| `VAL-18d`      | §8.2                                                    | Ref 15.2                                              |                                                                         |
| `VAL-18e`      | §8.2                                                    | Ref 14.6, Ref 15.2                                    |                                                                         |
| `VAL-19`       | §8.2                                                    | Ref 14.6, Ref 15.2                                    |                                                                         |
| `VAL-21`       | §1, §6, Build Acceptance, §8.2                          | Ref 2.13                                              | Test target, Billing continuity                                         |
| `W9`           | §3.1, §8.2                                              | Ref 3.7                                               | BA-06                                                                   |
