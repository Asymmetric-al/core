# Phase 17 System-Message Census — 2026-07-19

- **Program:** SiteStacker Parity
- **Phase:** 17 — System Messages & Template Management (`system-messages`)
- **Status:** planning census closed; implementation and Live activation not started
- **Runtime baseline revision:** `b14a8a369dfc495d293a1564a16b970329075fd4`
- **Planning-package baseline:** the Git-tracked Phase 17 files in this change;
  their reviewed commit and blob ids freeze the exact package
- **Normative product companions:** [Phase 17 PRD](./phase-17-system-messages-template-management.md),
  [executable manifest](./phase-17-system-message-executable-manifest.md), and
  the active `outbound-communications` OpenSpec delta
- **Informative evidence:** [research appendix](./phase-17-system-messages-template-management-research-evidence.md)
- **Phase 19 amendment (2026-07-24):** the three former generic statement
  planning keys are replaced by five finite Phase 19 meanings; this census now
  contains 18 Target Live candidates and 20 Reserved keys
- **Missionary support-event notification amendment (2026-11-30 founder ruling):**
  four Reserved missionary notification meanings (`missionary_gift_received_v1`,
  `missionary_gift_reversed_v1`, `missionary_recurring_paused_v1`, and
  `missionary_recurring_canceled_v1`, `KEY-R21`–`KEY-R24`, `OBL-042`–`OBL-045`)
  are added and `recurring_occurrence_missed_v1` (`KEY-R04`, `OBL-022`) is
  expanded for missionary terminal-miss email + in-product support under Core's
  **two-tier subtract-only notification model**: organizations set the tenant
  ceiling per event category and channel (in-app and/or Resend email — all five
  default ON for both channels), and within that enabled scope each missionary
  chooses per-event preferences (in-app on/off; Resend email immediate, daily
  summary, or off — defaulting to immediate + in-app, with offline check batches
  grouped into one email, donor anonymity enforced before emission, and zero raw
  decline codes or automatic outreach tasks). This census now contains 20 Target
  Live candidates and 24 Reserved keys; all additions remain runtime `Reserved`
  until their source occurrences, templates, delivery, privacy, and end-to-end
  proof pack pass
- **Phase 24 D44–D45 amendment (2026-08-29):** two tenant-scoped staff
  access-governance meanings are added as Target Live candidates with required
  in-product and optional Tenant-default-Off email steps; this census now
  contains 20 Target Live candidates and 20 Reserved keys. Their normative
  Reserved manifest profile exists, but both keys remain runtime `Reserved`
  until generated code, OpenSpec, publication/readiness, migrations, and the
  complete proof package pass together
- **Phase 24 D46 amendment (2026-08-29):** no access-request reminder meaning or
  key is added because D43 owns no source temporal requirement. Counts remain
  20 Target Live candidates and 20 Reserved keys. A later census may add a
  reminder only after Phase 12 ratifies its source time, stable meaning,
  cancellation/usefulness, recipient, and durable-idempotency contract; no
  placeholder row reserves that future decision
- **Phase 24 D47 amendment (2026-08-29):** a bounded candidate may become
  evidence-qualified and a separately activated Tenant profile may later become
  Phase 12 source policy, default Off and
  limited to one courtesy occurrence without deadline/access meaning. D47 adds
  no reminder key or executable artifact; counts remain 20 Target Live
  candidates and 20 Reserved keys until a complete D46/D47 admission and
  activation package—including the evidence gate, D48 cohort, D49 recipient,
  D50 clock, D51 policy-change/cancellation, D52 bounded usefulness, stable
  meaning, and
  channel proofs—independently earns a census row
- **Phase 24 D48 amendment (2026-08-29):** first cadence application is limited
  to genuine D43 request creations ordered after the first successful non-Off
  Phase 12 policy boundary. Existing requests cannot enter through age,
  timestamps, task/notification state, migration, replay, restore, or backfill.
  D48 adds no reminder key or executable artifact; counts remain 20 Target Live
  candidates and 20 Reserved keys. D49 recipient binding and D50 request-
  anchored elapsed eligibility and D51 policy Off/edit/re-enable behavior are
  now defined; D52 also supplies bounded late-usefulness. Stable meaning and
  channel proof remain required before any
  reminder census row can be proposed
- **Phase 24 D49 amendment (2026-08-29):** the one possible source occurrence
  seals the exact then-current D44 responsibility cohort once and every later
  presentation/channel may only narrow it. Proved zero is terminal;
  indeterminate releases nothing and retries the same occurrence; later route
  additions never backfill it. D49 creates no reminder key, manifest row, task,
  plan, channel, worker, or UI, so counts remain 20 Target Live candidates and
  20 Reserved keys. D50 now supplies request-anchored elapsed eligibility and
  D51 supplies source-fenced Off/prospective re-enable; D52 now supplies finite
  usefulness, while the remaining content/channel activation proof is still required before any
  reminder census row can be proposed
- **Phase 24 D50 amendment (2026-08-29):** one future D48-admitted request uses
  an immutable request-anchored elapsed eligibility instant: a trusted database
  source-created instant captured after D48 serialization plus an exact code-
  owned bounded whole-second duration yields one finite UTC not-before instant.
  Civil/working calendars, time zones, DST, weekends, D44/task changes,
  providers, and executors cannot move it; it is neither Due/Overdue nor a send
  promise. D50 adds no reminder key or executable artifact, so counts remain 20
  Target Live candidates and 20 Reserved keys. D51 now defines policy
  cancellation and D52 now defines bounded usefulness; exact timing profiles,
  stable meaning/content, channel, and activation proof remain required before
  any reminder census row can be proposed
- **Phase 24 D51 amendment (2026-08-29):** each successful Active-to-Off
  publication advances one monotonic source cancellation epoch; D48 admissions
  pin it, non-Off edits do not advance it, and re-enable carries it forward.
  Off-first prevents D49 seal and every later registered irreversible-effect
  admission; a boundary that commits first remains truthful
  history, including ambiguous external evidence, with no post-Off provider I/O
  or false recall. Off creates no current-work census/fanout, task, notification,
  message, provider mutation, or executable artifact. Counts remain 20 Target
  Live candidates and 20 Reserved keys. D52 now supplies useful-lateness; exact
  profiles, stable meaning/content, channels, and full activation proof remain
  required before any reminder census row can be proposed. The current email model's
  boundary is its pre-I/O submission-attempt fence; every future channel must
  separately prove its own boundary rather than inherit email assumptions
- **Phase 24 D52 amendment (2026-08-29):** each later activated complete timing
  profile must pin one finite product-owned half-open source interval
  `[not_before, useful_until)` in the successful D43 transaction. D49 seal and
  every still-unreleased reminder member/channel admission require a fresh
  trusted primary-database claim inside that interval plus all D43/D48/D49/D51
  and current authorization/privacy/channel gates. Equality at `useful_until`
  is terminal expiry; D49 indeterminate closes usefulness-expired/no-release
  without being guessed to zero, and no replay, restore, route repair,
  re-enable, worker, or provider retry creates catch-up. A pre-expiry external
  attempt's one admitted initial provider call may start, finish, or reconcile
  after expiry only as the immediate bounded continuation of the same pre-I/O
  critical section; a stalled/restarted process makes no call or retry. No new
  attempt or follow-up call may be admitted; a
  provider TTL may only narrow delivery. D52 adds no reminder key, profile,
  value, manifest row, task, message, plan, channel, worker, provider request,
  schema, OpenSpec, UI, or telemetry artifact. Counts remain 20 Target Live
  candidates and 20 Reserved keys. D53 exact complete pairs, stable meaning/
  content, channels, and full activation proof remain required before any
  reminder census row can be proposed
- **Phase 24 D53 amendment (2026-08-29):** cadence remains Off by normative
  absence until an exact complete timing pair passes D47's preregistered
  representative-evidence gate. A pass creates only an evidence-qualified
  proposal; it does not add a profile, key, manifest/census row, policy, plan,
  step, worker, flag, setting, placeholder, or runtime evidence system. A later
  independently reviewed activation package must also close D46–D55 source
  semantics, stable meaning/content, every channel included in that activation
  package, authorization/RLS/privacy,
  retention, accessibility/localization, concurrency/idempotency, load,
  migration/mixed-version, disable/repair, OpenSpec, manifest, tests, and
  release evidence before the exact immutable code-owned identity/revision can
  become selectable. Every later channel requires its own complete proof.
  Tenant policy may reference only a fully activated
  identity, never author timing values. Counts remain 20 Target Live
  candidates and 20 Reserved keys
- **Phase 24 D54 amendment (2026-08-29):** one later activated reminder source
  occurrence may atomically create at most one distinct required local item for
  each exact still-qualified D49 sealed member and place it only in a deterministic recipient-
  private Access-review attention group for the same Tenant, exact D43 request,
  role/surface/privacy boundary, and uninterrupted D44 responsibility lineage.
  An eligible `holder_access_review_requested_v1` item may be the other child;
  the multi-request `access_request_responsibility_updated_v1` aggregate never
  joins. A missing initial child stays missing and yields a complete one-child
  group. Each child keeps independent engagement/history; only the new child
  receives fresh unread state, while the group contributes at most one derived
  unread badge and owns no business/engagement truth. The later activation must
  atomically prove D43/D48/D49/D51/D52/current authorization and register one
  reminder-specific source-end rule. It must not inherit D45's initial-email
  family plan; local presentation is required and external reminder steps stay
  absent until separately admitted. D54 names/reserves no key and adds no
  manifest row, profile, plan, step, renderer, publication, schema, OpenSpec,
  runtime, or UI. Counts remain exactly 20 Target Live candidates and 20
  Reserved keys; no placeholder key exists
- **Phase 24 D55 amendment (2026-08-29):** one future activated timing-profile
  revision may be subject to one irreversible, append-only platform safety
  withdrawal that preserves every Tenant-selected policy head while making the
  derived effective cadence Off. It is exact-revision-specific, narrowing only,
  terminal, and distinct from retirement, Tenant Off, a feature flag, provider
  pause, or fallback selection. Every selection, D43 admission, D49 seal, local
  release, and external irreversible boundary must atomically prove it absent;
  missing/unknown/stale safety proof fails closed only for the optional reminder.
  Unreleased work closes safety-withdrawn/no-release, a released local reminder
  loses active/unread contribution under its own source-end rule, definitely
  unsubmitted external work suppresses, and already admitted ambiguous provider
  work only completes/reconciles its one frozen call. The future settings
  projection preserves **[Profile] — unavailable** outside selectable choices
  and allows only deliberate Off/another-activated-profile Save; no Tenant-head
  rewrite, mass fanout, notification, task, clear, substitute, or catch-up is
  permitted. D56 must still settle authority/evidence review. D55 adds no key,
  profile, withdrawal row, manifest entry, plan/step, schema/RLS, OpenSpec,
  runtime, UI, flag, worker, telemetry, or count. Counts remain exactly 20
  Target Live candidates and 20 Reserved keys

## Purpose and Truth Posture

This is the durable M0 inventory required by D16. It answers four different questions without collapsing them:

1. What actually sends, binds, or records outbound email in the observed repository?
2. Which stable message meanings are planned for Phase 17?
3. Which product-message obligations have a deliberate key or deferral?
4. What must a mechanical closure gate prove before any key becomes Live?

The answers below are **specified**, not implemented. “Target Live” is a delivery target, not current runtime truth. All 44 planning keys begin `Reserved`; a Target Live candidate becomes `Live` only after its complete key-specific proof pack passes. No row below proves a producer has migrated, a tenant is ready, a provider submission is safe, or a feature is available.

The original 18 Target Live keys in this census are explicitly tenant scope
through their named executable-manifest profiles. The two Phase 24 D44–D45 keys
are also explicitly tenant-scoped catalog candidates. Their normative Reserved
`profile.access_governance_attention@1` and required manifest fields now exist,
but grant no activation authority until generated code, OpenSpec, migrations,
publication/readiness, and every key-specific proof pass together. No key may
infer scope from a recipient or
publication. Eve/platform-operator meanings remain deferred until an exact
platform profile and stable key pass the separate platform-scope proof gate.
Asym customer-account bootstrap/security mail is also deferred, but it is not
an Eve recipient branch: its future owner must define a separate verified app-
account recipient/trigger authority before it can enter the catalog.

The runtime SHA is intentionally separate from the planning-package commit. Code
anchors describe what was observed at that runtime baseline; the checked-in
planning package records the proposed disposition. Neither substitutes for a
census at the implementation branch head. M0, every key activation, and final
Phase 17 release must record the actual code SHA, catalog generation, manifest
hash, census-tool version, allow-list hash, sorted result hash, and result.

### Reproducible scan protocol

The M0 implementation must turn this dated manual scan into a checked-in script
that follows this exact protocol:

1. Scan Git-tracked files at one recorded commit; never combine unstaged or
   ignored files with the result.
2. Include `apps/**`, `packages/**`, `supabase/**`, `openspec/**`, and
   `docs/prds/sitestacker-parity/**`. Exclude `.git`, dependency/build/cache
   directories, coverage, and `.scratch`. Keep tests/fixtures/examples as a
   separate classified input set rather than silently discarding them.
3. Search, at minimum, Resend construction and every individual/batch send or
   receive method; `sendEmail` definitions/imports/callers; product notification
   writers; receipt/correction/approval senders; template/binding reads;
   `email_send_logs`, `email_events`, `notification_queue`; Supabase Auth hook
   configuration; webhook routes; scheduled/background producers; inbound
   seams; test sends; canaries; and provider/template identifiers.
4. Normalize paths to repository-relative `/` form, sort rows by path/symbol,
   deduplicate exact matches, and require one reviewed disposition for every
   result. The allow-list is explicit, versioned, and hashed; `Unknown` fails.
5. Emit the scan command/tool version, include/exclude sets, pattern-set hash,
   allow-list hash, row count, sorted-result SHA-256, and repository commit. A
   rerun with the same inputs must reproduce the same hash.

Every direct-send/tooling allow-list entry, including a documentation example
or test fixture, records its exact path/symbol, one closed allow-list class
(`nonproduction_documentation` or `nonproduction_test_fixture`), accountable
owner, `reviewed_at`, mandatory `review_trigger`, and exactly one of
`expires_at` or an explicit `review_reason`. A review-reason entry is re-approved at M0, every
catalog activation, and final release, and is invalidated immediately by a
path, content, import-graph, or production-bundle-reachability change. The entry
exempts only the proved nonproduction example or fixture; it never authorizes
runtime provider I/O.

The initial implementation PR must check in that script and its first immutable
output before any contract becomes Live. A later runtime writer, changed scan
input, or hash drift invalidates the prior closure result and blocks activation
until reviewed.

## Census Row Vocabulary

Every discovered item receives exactly one disposition:

- `target_live_candidate` — stable key is planned to become Live only after exact proof;
- `reserved` — stable meaning exists but no Phase 17 send/readiness/publication path may exist yet;
- `retired` — historical meaning only; new intent is rejected;
- `operational_test` — connection/template/canary operation, not a product message;
- `human_authored_external` — owned by its human-message product, not this catalog;
- `inbound_owned_elsewhere` — inbound/reply ingestion owned by Phase 26;
- `history_only_alias` — legacy family/variant retained only for truthful migration/history;
- `deferred_with_owner` — obligation is inventoried but lacks a proved occurrence contract;
- `not_a_message` — a dashboard/source projection, not a communication occurrence;
- `remove_or_retire` — no current producer or valid future authority is proved.

`Unknown` is never a shippable disposition.

## Current Runtime Send, Binding, and History Census

> **Note of 2026-12-25 (#874):** the table below is the record of July 19 and is
> not updated. The current state of the `RUN` rows, with their places in the
> code, owners, dispositions and closures, is the list in
> `scripts/lib/message-census-rows.mts`. `bun run verify:message-census` holds
> it against the code. The IDs keep their meaning, and new places start at
> `RUN-024`.

The dated search covered Resend construction and send methods, `sendEmail` imports and callers, receipt/correction/approval writers, template and binding readers, provider webhooks, Supabase Auth email-hook configuration, scheduled/background senders, `notification_queue`, and outbound/inbound history tables. Tests are retained as explicit operational rows rather than silently discarded.

| Row       | Exact baseline repository anchor and symbol                                                                                                                                                                                                                                            | Observed role                                                                                                 | Disposition               | Required closure                                                                                                                                                                                                                                                                                                                                                                         |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RUN-001` | `packages/email/resend.ts:112` `createResendClientInstance`; `:815` `validateResendApiKey`; `:944` `sendEmail`; `:1091` `verifyResendWebhookSignature` (`:1114` direct `new Resend`); `:1143` `getReceivedEmail`; `:1166` `listReceivedEmailAttachments`; `:1197` `createResendClient` | Located Resend-only adapter construction, validation, send, webhook-verification, and inbound-read primitives | `not_a_message`           | Retain the adapter behind Phase 6/17 preparation, connection, transport, and verified webhook/inbound operations. Converge both direct constructors through the adapter-owned factory; it owns no product meaning, content resolution, sender choice, credential custody, or tenant authorization. Architecture CI rejects provider SDK construction/send/receive outside this boundary. |
| `RUN-002` | `packages/api/src/giving/receipts.ts:310` `deliverReceiptEmailForGift`; `:429` `sendStagedGiftReceipt`; `:468` `sendUpdatedReceiptSnapshotEmail`                                                                                                                                       | Successful and replacement/updated receipt content, send, consent skip, and send-log persistence              | `target_live_candidate`   | Migrate one source occurrence at a time to `giving_receipt_issued_v1` and `giving_receipt_replaced_v1`; Phase 7 source facts/issuance effects and Phase 18 exact artifact/currentness remain authoritative, and old/new writers never both send one occurrence.                                                                                                                          |
| `RUN-003` | `packages/api/src/admin/contribution-operations/notifications/send.ts:391` `sendContributionCorrectionNotification`                                                                                                                                                                    | Current contribution-correction render/send variants                                                          | `target_live_candidate`   | Replace direct content authority with exact Target Live correction contracts while preserving mutually exclusive generic/partial/full-refund predicates and contract-specific no-fallback behavior.                                                                                                                                                                                      |
| `RUN-004` | `packages/api/src/admin/contribution-operations/notifications/store.ts:181` `readActiveTemplateBinding`; `:368` `sendContributionCorrectionNotificationFromSupabase`                                                                                                                   | Legacy family/variant binding resolver                                                                        | `history_only_alias`      | Treat as a one-way read-only migration/history adapter. It grants no lifecycle, readiness, publication, recipient, or send authority.                                                                                                                                                                                                                                                    |
| `RUN-005` | `packages/api/src/admin/contribution-operations/approval-notifications.ts:99` `planApprovalNotifications`; `:443` `ensureCorrectionApprovalWorkflow`; `:600` `recordCorrectionApprovalOutcome`; `:727` `processCorrectionApprovalSla`                                                  | Approval request/reminder/escalation/outcome in-product and email planning                                    | `target_live_candidate`   | Map only proved source occurrences to the four Target Live approval keys. Source state remains completion truth; read/archive/email delivery never approves or resolves work.                                                                                                                                                                                                            |
| `RUN-006` | `packages/api/src/admin/contribution-operations/approval-notification-email.ts:155` `deliverApprovalEmailNotifications`                                                                                                                                                                | Email sibling for planned approval notifications                                                              | `target_live_candidate`   | Convert to an optional contract-declared email step alongside required in-product truth and preserve exact eligible-role recipient and semantic identity.                                                                                                                                                                                                                                |
| `RUN-007` | `packages/api/src/admin/mission-control-automations/adapters.ts:27` `sendContributionCorrectionNotification`                                                                                                                                                                           | Existing automation caller seam                                                                               | `not_a_message`           | Inventory as a caller, not a workflow/send platform. Phase 34 may invoke a Live governed action but cannot bypass the contract or own Phase 17 execution.                                                                                                                                                                                                                                |
| `RUN-008` | `packages/api/src/email/test-send.ts:67` `POST`                                                                                                                                                                                                                                        | Resend connection test                                                                                        | `operational_test`        | Keep outside donor/system-message catalog and ordinary history; retain only minimized connection-readiness proof.                                                                                                                                                                                                                                                                        |
| `RUN-009` | `packages/api/src/email/template-test-send.ts:154` `sendTemplateTestEmail`; `:387` `POST_STORED_TEMPLATE`                                                                                                                                                                              | Synthetic template test send                                                                                  | `operational_test`        | Use approved synthetic fixtures, visibly mark test output, and keep it outside recipient product-message history.                                                                                                                                                                                                                                                                        |
| `RUN-010` | `packages/api/src/email/webhooks/resend.ts:85` `insertEmailEvent`; `:702` outbound event reduction                                                                                                                                                                                     | Signed outbound provider-evidence reducer                                                                     | `not_a_message`           | Evolve into one per-connection raw-signature, replay-safe, same-scope reducer whose connection revision derives the exact owner. It creates no product meaning and authorizes no replacement send.                                                                                                                                                                                       |
| `RUN-011` | `apps/admin/app/api/email/webhooks/resend/route.ts:1` exported `POST`                                                                                                                                                                                                                  | Route exposing the Resend webhook adapter                                                                     | `not_a_message`           | Keep one route per proved connection authority. Route existence alone proves no secret revision, region, owner binding, event mapping, or readiness.                                                                                                                                                                                                                                     |
| `RUN-012` | `packages/api/src/email/template-store.ts:14-16` `EMAIL_TEMPLATES_TABLE`, `EMAIL_TEMPLATE_VERSIONS_TABLE`, `EMAIL_TEMPLATE_SYSTEM_BINDINGS_TABLE`                                                                                                                                      | Mutable template head, immutable versions, and legacy binding CRUD                                            | `not_a_message`           | Migrate to canonical structured drafts, immutable publications, and generated trigger projections; preserve truthful legacy history and never treat `is_active` as Live/readiness.                                                                                                                                                                                                       |
| `RUN-013` | `supabase/migrations/20260611151000_contribution_correction_notifications.sql:3` `email_template_system_bindings`                                                                                                                                                                      | Service-only tenant/family/variant binding                                                                    | `history_only_alias`      | Retain only as the one-way history alias after exact stable-key cutover; never use as generalized registry or activation authority.                                                                                                                                                                                                                                                      |
| `RUN-014` | `supabase/schema.sql:295` `email_send_logs`; `:378` `email_events`; `supabase/migrations/20260402090000_resend_email_foundation_backfill.sql:101`                                                                                                                                      | Existing outbound send-log and provider-event evidence stores                                                 | `not_a_message`           | Migrate/minimize into the one Phase 6/17 history spine under D14, retaining truthful linkage without a second history authority.                                                                                                                                                                                                                                                         |
| `RUN-015` | `supabase/schema.sql:486,1312` `notification_queue`; `supabase/migrations/20260214090000_foundation_1_schema.sql:36`; `supabase/migrations/20260226113000_authz_memberships_foundation.sql:313`                                                                                        | Legacy queue with conflicting schema-snapshot/migration RLS evidence and no located production worker         | `remove_or_retire`        | Do not revive it. Verify deployed state and Data-API reachability, classify/migrate any proved required data, then retire through a separate safe schema change or prove one bounded non-transport owner.                                                                                                                                                                                |
| `RUN-016` | `supabase/config.toml` complete-file negative scan: no active `[auth.hook.send_email]` stanza                                                                                                                                                                                          | No active custom Send Email Hook located                                                                      | `reserved`                | Supabase Auth meanings stay Reserved until D6's raw-body signed hook and complete action/recipient mapping are implemented and proved.                                                                                                                                                                                                                                                   |
| `RUN-017` | `packages/api/src/workflows/adapters/inbound-email.ts:26` `INBOUND_TABLE`; `:55` `loadInboundEmailForWorkflow`                                                                                                                                                                         | Inbound-provider workflow adapter                                                                             | `inbound_owned_elsewhere` | Phase 26 owns inbound/reply ingestion and bodies; no inbound row creates Phase 17 outbound meaning.                                                                                                                                                                                                                                                                                      |
| `RUN-018` | `packages/email/README.md:8-14` `sendEmail` example                                                                                                                                                                                                                                    | Documentation example                                                                                         | `not_a_message`           | Allow-list class `nonproduction_documentation`; owner: Phase 6 email-adapter maintainer; reviewed 2026-07-19; review reason: document the sole adapter API; review at every closure and on any path/content/import/bundle-reachability change. Runtime reachability invalidates the entry.                                                                                               |
| `RUN-019` | `tests/unit/packages/email/resend.test.ts:36` and later `sendEmail` fixtures                                                                                                                                                                                                           | Provider adapter unit fixtures                                                                                | `operational_test`        | Allow-list class `nonproduction_test_fixture`; owner: Phase 6 email-adapter maintainer; reviewed 2026-07-19; review reason: exercise the sole adapter; review at every closure and on any path/content/import/bundle-reachability change. Runtime reachability invalidates the entry.                                                                                                    |
| `RUN-020` | `packages/api/src/admin/support-hub/mutations/conversations.ts:73` `sendSupportReply`; `packages/api/src/admin/support-hub/adapter/supabase.ts:602` `outbound_send_log_id`; `supabase/migrations/20260515025814_support_hub_core_modules.sql:297`                                      | Human-authored Support Hub correspondence and historical outbound linkage                                     | `human_authored_external` | Support Hub owns the human message and body. Its history FK does not grant Phase 17 product meaning or template authority.                                                                                                                                                                                                                                                               |
| `RUN-021` | `packages/api/src/email/webhooks/resend.ts:554,651,759` `email.received` branches                                                                                                                                                                                                      | Signed inbound Resend-event path                                                                              | `inbound_owned_elsewhere` | Phase 26 owns inbound message ingestion. Share verified connection evidence where appropriate, but never treat inbound content as a Phase 17 System message.                                                                                                                                                                                                                             |
| `RUN-022` | `apps/admin/app/api/email/connect/route.ts:1` exported `POST`/`DELETE`; `packages/api/src/email/connect.ts:193` `POST`, `:280` `DELETE`; `packages/api/src/email/settings-store.ts:155` `upsertTenantEmailSettings`                                                                    | Tenant Resend connection validation, credential/settings write, and disconnect path                           | `not_a_message`           | Replace or migrate through D10's tenant-owned connection aggregate and revisioned encrypted-secret custody. Preserve a six-step saved-progress setup and explicit disconnect semantics; this path grants no message meaning, readiness, sender choice, or cross-tenant credential access.                                                                                                |
| `RUN-023` | `packages/api/src/email/webhooks/resend.ts:713` `email_suppressions.upsert` with `source: "resend"` and unique `(tenant_id,email,suppression_type)`                                                                                                                                    | Provider bounce/complaint/suppressed events write tenant email-suppression evidence                           | `not_a_message`           | Preserve as an explicit Phase 3 contactability/suppression writer behind the signed same-connection reducer. Bind it to the exact tenant, address revision, event, cause, and provenance; make replay idempotent; never let suppression data choose scope or fabricate message meaning.                                                                                                  |

### Runtime Search Conclusion

At this dated baseline, the located production email writer chain converges on
`packages/email/resend.ts::sendEmail`; product content is currently authored by
receipts, contribution-correction notifications, and approval-email code. The
tenant connection route/settings store owns current Resend setup writes, and the
signed outbound webhook currently writes provider-derived suppression evidence
to `email_suppressions`. The census found no active Supabase custom Send Email
Hook and no production `notification_queue` worker. These are bounded
observations, not permanent truths. A changed codebase invalidates the conclusion
until the mechanical census is rerun.

## Forty-Four-Key Planning Catalog

There are exactly 20 Target Live candidates and 24 Reserved keys in this planning generation. There are zero fresh-build Retired keys. Runtime lifecycle is initially `Reserved` for every row.

### Target Live Candidates — Initially Reserved

| Row | Stable key | Owner/source meaning | Required activation proof focus |
| --------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `KEY-L01` | `giving_receipt_issued_v1` | Phase 7 successful issuance facts plus Phase 18 exact current receipt artifact | Receipt tracer; legal recipient, protected receipt facts/action, required email, Giving sender/reply purpose, no engagement-as-truth |
| `KEY-L02` | `giving_receipt_replaced_v1` | Phase 7 replacement authorization plus Phase 18 exact current successor artifact | Supersession identity and current artifact; prior history immutable |
| `KEY-L03` | `contribution_refund_failed_v1` | Terminal failed refund operation | Failed is not refunded; no raw decline; support action; no false money movement |
| `KEY-L04` | `contribution_refund_completed_v1` | Completed refund with unspecified refund kind | Generic predicate excludes known partial/full occurrences; amount/date/finality protected |
| `KEY-L05` | `contribution_partial_refund_completed_v1` | Completed partial refund | Original/refund/remainder source facts and mutually exclusive predicate |
| `KEY-L06` | `contribution_full_refund_completed_v1` | Completed full refund | Source-confirmed zero remainder/finality and receipt impact |
| `KEY-L07` | `contribution_amount_corrected_v1` | Posted contribution amount corrected | Old/new money and artifact consequence source-owned |
| `KEY-L08` | `contribution_designation_changed_v1` | Posted designation corrected | Previous/current designation subject to recipient privacy projection |
| `KEY-L09` | `contribution_receipt_corrected_v1` | Phase 7 correction effect produced a Phase 18 successor artifact | Exact Phase 18 current-artifact action; mutually exclusive with generic replacement for one source identity |
| `KEY-L10` | `contribution_payment_state_corrected_v1` | Provider-confirmed payment truth corrected | Old/new state, finality, receipt/statement impact; no inferred settlement |
| `KEY-L11` | `contribution_donor_relinked_v1` | Contribution Party association corrected | Permitted affected recipient; no previous/new Party identity disclosure |
| `KEY-L12` | `contribution_approval_requested_v1` | Approval requires staff attention | Exact eligible approver role; required in-product item; source task owns completion |
| `KEY-L13` | `contribution_approval_reminder_v1` | Existing approval remains due at producer-owned reminder point | No tenant timer, duplicate task, or fabricated urgency |
| `KEY-L14` | `contribution_approval_escalated_v1` | Producer marks approval escalated | Exact escalation recipient and state; no automatic approval |
| `KEY-L15` | `contribution_approval_outcome_v1` | Requester receives final approval decision | Exact requester/decision; notification engagement changes nothing |
| `KEY-L16` | `system_message_publication_review_requested_v1` | Protected publication candidate needs independent review | Exact Phase 12 reviewer, immutable candidate, in-product action, no approval by email click |
| `KEY-L17` | `system_message_publication_changes_requested_v1` | Reviewer requested changes | Exact candidate/editors and metadata; comment/body stays on authorized surface |
| `KEY-L18` | `system_message_delivery_needs_attention_v1` | D10/D15 repair case meaningfully changed | Grouped cause/owner/action; required in-product path independent of broken email; no credentials/content |
| `KEY-L19` | `holder_access_review_requested_v1` | A D43 holder direct-grant review becomes personally actionable to a newly admitted D44 coordinator | Exact current D44 recipient generation; required in-product plus optional immediate email with Tenant default Off and recipient `inherit                                                                                                                                                                                 | disabled` narrowing; authenticated source action; source-end mapping; generic email with no request/grant body, tracking, or inline decision |
| `KEY-L20` | `access_request_responsibility_updated_v1` | A D44 route revision newly admits one coordinator to existing pending reviews | One safe aggregate recipient occurrence with sealed child set/end proof; required in-product plus at most one optional grouped email per recipient/application generation under the Tenant-default-Off and self opt-out policy; no per-request bell/email fanout, continuing/removed-recipient notice, or task authority |

### Reserved Planning Keys — No Runtime Path

| Row       | Stable key                              | Owner/source meaning                                                                      | Blocker before Live consideration                                                                                                                                                                                           |
| --------- | --------------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `KEY-R01` | `statement_current_updated_v1`          | Meaningful exact-current statement successor                                              | Source/exposure proof, exact current artifact, authorized recipient and safe meaning                                                                                                                                        |
| `KEY-R02` | `recurring_recovery_started_v1`         | Phase 16 card recovery episode began                                                      | Exact Phase 16 source facts, recipient, consent, and occurrence contract                                                                                                                                                    |
| `KEY-R03` | `recurring_action_required_v1`          | Donor payment action required                                                             | Producer-owned D6 action, no raw decline, exact recovery state                                                                                                                                                              |
| `KEY-R04` | `recurring_occurrence_missed_v1`        | One recurring occurrence is terminally missed                                             | D8/D16 role-safe steps, no debt/backcharge, no per-attempt missionary noise; missionary terminal-miss step uses two-tier tenant ceiling + per-event in-app/Resend email preference (amended 2026-11-30)                     |
| `KEY-R05` | `recurring_payment_truth_corrected_v1`  | Recurring payment truth corrected                                                         | Provider-confirmed correction, Phase 7 source effects, and any Phase 18 artifact consequences                                                                                                                               |
| `KEY-R06` | `recurring_ach_initiated_v1`            | ACH occurrence initiated/processing                                                       | Processing must not be called received; official receipt waits for success                                                                                                                                                  |
| `KEY-R07` | `recurring_upcoming_charge_v1`          | Required upcoming semiannual/annual charge notice                                         | Contract-declared cadence/notice law and amount/date/manage facts                                                                                                                                                           |
| `KEY-R08` | `recurring_schedule_changed_v1`         | Recurring arrangement changed                                                             | Effective dates, in-flight behavior, and provider-sync truth                                                                                                                                                                |
| `KEY-R09` | `fixed_pledge_upcoming_v1`              | Optional fixed-pledge expectation upcoming                                                | Gentle enrolled profile; no debt or cash claim                                                                                                                                                                              |
| `KEY-R10` | `fixed_pledge_source_aware_followup_v1` | No applied gift after enrolled expectation                                                | Processing/matching uncertainty and stop-purpose action                                                                                                                                                                     |
| `KEY-R11` | `identity_account_claim_invitation_v1`  | Phase 4 legacy account-claim invitation                                                   | Fresh invitation authority, D6 protected handoff, expiry/revocation                                                                                                                                                         |
| `KEY-R12` | `identity_magic_link_v1`                | Supabase magic-link sign-in                                                               | Signed hook, exact tenant/recipient/action mapping, five-second budget                                                                                                                                                      |
| `KEY-R13` | `identity_email_otp_v1`                 | Supabase email OTP                                                                        | Exact adopted auth flow, secret exclusion, producer-owned rate/expiry                                                                                                                                                       |
| `KEY-R14` | `identity_password_recovery_v1`         | Supabase password recovery                                                                | Scanner-resistant landing, fresh proof, terminal-state contract                                                                                                                                                             |
| `KEY-R15` | `identity_email_change_v1`              | Supabase secure/non-secure email-change confirmation                                      | Old/new recipient cardinality and exact token/hash mapping                                                                                                                                                                  |
| `KEY-R16` | `document_artifact_ready_v1`            | Phase 18 immutable artifact ready                                                         | Artifact-owner recipient and protected authenticated download                                                                                                                                                               |
| `KEY-R17` | `statement_current_available_v1`        | Ordinary frozen current-statement delivery occurrence                                     | Frozen occurrence, exact current artifact, recipient and delivery contract                                                                                                                                                  |
| `KEY-R18` | `statement_current_withdrawn_v1`        | Current statement withdrawn without a successor                                           | Source-owned withdrawal, purpose/jurisdiction admission, safe contextual help                                                                                                                                               |
| `KEY-R19` | `statement_additional_copy_ready_v1`    | Fresh exact-current additional-copy fulfillment                                           | Fresh copy identity, exact current authority, no lifecycle replay or rerender                                                                                                                                               |
| `KEY-R20` | `statement_delivery_attention_v1`       | Grouped statement-delivery condition needs staff care                                     | Actionable cause/owner contract, in-product path, no donor failure message or raw cause                                                                                                                                     |
| `KEY-R21` | `missionary_gift_received_v1`           | Approved gift (or grouped offline batch) credits missionary live balance                  | Phase 13/15/21 source occurrence, Phase 12 recipient auth, anonymity floor, two-tier tenant ceiling + missionary per-event in-app/Resend email preference, batch grouping                                                   |
| `KEY-R22` | `missionary_gift_reversed_v1`           | Posted gift reversal (refund/return/chargeback/NSF/void) reduces missionary live balance  | Phase 13/21 reversal occurrence, Phase 12 recipient auth, anonymity floor, no raw bank/gateway reason, two-tier tenant ceiling + missionary per-event in-app/Resend email preference                                        |
| `KEY-R23` | `missionary_recurring_paused_v1`        | Donor or authorized staff pauses a recurring gift to an authorized missionary assignment  | Phase 16 pause occurrence, Phase 12 recipient auth, anonymity floor, calm factual wording, two-tier tenant ceiling + missionary per-event in-app/Resend email preference; no card/bank details or automatic outreach tasks  |
| `KEY-R24` | `missionary_recurring_canceled_v1`      | Donor or authorized staff cancels a recurring gift to an authorized missionary assignment | Phase 16 cancel occurrence, Phase 12 recipient auth, anonymity floor, calm factual wording, two-tier tenant ceiling + missionary per-event in-app/Resend email preference; no card/bank details or automatic outreach tasks |

## Forty-Five Product-Obligation and Disposition Categories

This table is an obligation inventory, not permission to mint speculative keys. `Coming later` visibility is quiet and read-only; deferred rows have no tenant editor, binding, preview, readiness control, or runtime send path.

| Row       | Product meaning                                                      | Source/owner anchor                                                | Disposition                                                                                                              | Blocker or migration rule                                                                                                                                                                                                                                                         | Tenant visibility                      |
| --------- | -------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `OBL-001` | Account claim invitation                                             | Phase 4 PRD and `identity_account_claim_invitation_v1`             | Reserved key                                                                                                             | Exact invitation producer, recipient, expiry, revocation, D6 handoff                                                                                                                                                                                                              | Coming later                           |
| `OBL-002` | Magic link and adopted email OTP                                     | Supabase Auth plus Phase 4                                         | Two Reserved keys                                                                                                        | Signed Send Email Hook and exact action/recipient map                                                                                                                                                                                                                             | Coming later                           |
| `OBL-003` | Password recovery                                                    | Supabase Auth plus Phase 4                                         | Reserved key                                                                                                             | Scanner-resistant landing and fresh proof                                                                                                                                                                                                                                         | Coming later                           |
| `OBL-004` | Email confirmation/change and reauthentication                       | Supabase Auth plus Phase 4                                         | Email-change Reserved; other split deferred                                                                              | Secure/non-secure recipient/token/cardinality semantics must be proved                                                                                                                                                                                                            | Coming later only for existing key     |
| `OBL-005` | Password/email/security change completed notice                      | Phase 4 or future security owner                                   | Deferred with owner                                                                                                      | No stable producer/recipient occurrence proved                                                                                                                                                                                                                                    | Hidden inventory                       |
| `OBL-006` | Staff/donor account invitation or membership change                  | Phases 4/12                                                        | Deferred with owner                                                                                                      | Separate authorization notice from marketing; prove exact recipient                                                                                                                                                                                                               | Hidden inventory                       |
| `OBL-007` | Donor profile/address/contact change confirmation                    | Donor self-service owner                                           | Deferred with owner                                                                                                      | Source command and security consequence not fixed                                                                                                                                                                                                                                 | Hidden inventory                       |
| `OBL-008` | One-time gift acknowledgement                                        | Phases 7/13                                                        | Deferred with owner                                                                                                      | Must be distinct from official receipt and have an emitted occurrence                                                                                                                                                                                                             | Hidden inventory                       |
| `OBL-009` | Successful gift receipt                                              | Phase 7                                                            | `giving_receipt_issued_v1` Target Live candidate                                                                         | Receipt tracer and complete Live proof                                                                                                                                                                                                                                            | Messages only after Live               |
| `OBL-010` | Receipt replacement, correction, void, supersession                  | Phase 7 source facts/authorization + Phase 18 artifact/currentness | Replacement/correction candidates; other meanings deferred                                                               | Distinct mutually exclusive source and exact-artifact occurrences; no history mutation                                                                                                                                                                                            | Eligible key only                      |
| `OBL-011` | Refund, return, chargeback, payment-state correction                 | Phase 13/contribution operations                                   | Enumerated correction candidates; missing meanings deferred                                                              | Do not conflate provider events or refund variants                                                                                                                                                                                                                                | Eligible key only                      |
| `OBL-012` | ACH initiated/processing confirmation                                | Phase 13 or 16 by occurrence                                       | Recurring key Reserved; one-time deferred                                                                                | Owner must distinguish initiation, settlement, return                                                                                                                                                                                                                             | Coming later                           |
| `OBL-013` | ACH success/failure/return                                           | Phases 13/16 plus 7                                                | Receipt/correction action; no generic success key                                                                        | Avoid duplicate receipt and false finality                                                                                                                                                                                                                                        | Hidden inventory                       |
| `OBL-014` | Recurring arrangement created/confirmed                              | Phase 16                                                           | Deferred unless exact producer contract exists                                                                           | Do not infer a key from UI confirmation                                                                                                                                                                                                                                           | Hidden inventory                       |
| `OBL-015` | Recurring schedule/amount/destination/end changed                    | Phase 16                                                           | `recurring_schedule_changed_v1` Reserved                                                                                 | Exact effective/in-flight/provider-sync facts                                                                                                                                                                                                                                     | Coming later                           |
| `OBL-016` | Recurring skipped, paused, resumed, canceled                         | Phase 16                                                           | Source/context projection; email key deferred                                                                            | Stable separate email meaning must be emitted and owned                                                                                                                                                                                                                           | Hidden inventory                       |
| `OBL-017` | Recurring recovery/action required/missed/corrected                  | Phase 16                                                           | Four Reserved keys                                                                                                       | D7/D8/D15 contracts, exact Party/role and no backcharge truth                                                                                                                                                                                                                     | Coming later                           |
| `OBL-018` | Upcoming recurring charge                                            | Phase 16                                                           | Reserved key                                                                                                             | Only contract-declared cadences and required notice facts                                                                                                                                                                                                                         | Coming later                           |
| `OBL-019` | Payment method updated/expiring/unusable                             | Phase 16/payment-method owner                                      | Deferred except action-required overlap                                                                                  | Exact source state/action; no raw provider event as meaning                                                                                                                                                                                                                       | Hidden inventory                       |
| `OBL-020` | Fixed pledge upcoming/source-aware follow-up                         | Phase 16                                                           | Two Reserved keys                                                                                                        | Explicit enrollment, gentle profile, no debt claim                                                                                                                                                                                                                                | Coming later                           |
| `OBL-021` | Missionary recurring pause & cancel visibility/notification          | Phase 16 plus 2026-11-30 founder amendment                         | `missionary_recurring_paused_v1` & `missionary_recurring_canceled_v1` Reserved keys (`OBL-044`/`OBL-045`)                | Default-on in-product + Resend email under two-tier tenant ceiling + missionary per-event preference; calm factual copy, anonymity enforced, no automatic outreach tasks                                                                                                          | Coming later                           |
| `OBL-022` | Missionary terminal recurring miss                                   | Phase 16 plus D8 plus 2026-11-30 founder amendment                 | In-product + Resend email step of exact `recurring_occurrence_missed_v1` contract                                        | Terminal occurrence only (zero per-attempt retry noise); two-tier tenant ceiling + missionary per-event preference; calm factual copy, no raw decline codes or automatic outreach tasks                                                                                           | Coming later with parent key           |
| `OBL-023` | DAF/tribute/matching/church recognition acknowledgement              | Phase 14                                                           | Deferred with owner                                                                                                      | Exact recognition occurrence and legal recipient missing                                                                                                                                                                                                                          | Hidden inventory                       |
| `OBL-024` | Artifact ready/download notice                                       | Phase 18                                                           | Reserved key                                                                                                             | Immutable artifact, recipient, D6 download action                                                                                                                                                                                                                                 | Coming later                           |
| `OBL-025` | Statement available/update/withdrawal/copy/delivery attention        | Phases 18/19 plus 7                                                | Five finite Phase 19 Reserved keys                                                                                       | Exact producer meaning, artifact/currentness, legal recipient, purpose, exposure, and delivery-attention proof                                                                                                                                                                    | Coming later for existing keys         |
| `OBL-026` | Annual tax summary or other official document delivery               | Phases 18/19                                                       | Deferred with owner                                                                                                      | Document class, jurisdiction, legal recipient not fixed                                                                                                                                                                                                                           | Hidden inventory                       |
| `OBL-027` | Contribution correction approval request/reminder/escalation/outcome | Contribution operations                                            | Four Target Live candidates                                                                                              | Exact source predicates, eligible role, required in-product projection                                                                                                                                                                                                            | Messages after Live                    |
| `OBL-028` | Generic staff assignment or mention                                  | Owning CRM/workflow phase                                          | Deferred with owner                                                                                                      | Typed source/destination absent; D8 is presentation only                                                                                                                                                                                                                          | Hidden inventory                       |
| `OBL-029` | Task deadline/overdue/escalation                                     | Phase 34 or owning domain                                          | Deferred with owner                                                                                                      | Producer owns clock/completion; no generic timer key                                                                                                                                                                                                                              | Hidden inventory                       |
| `OBL-030` | Workflow form/file/reference request                                 | Phase 34                                                           | Deferred with owner                                                                                                      | Future workflow must call an already-Live typed contract                                                                                                                                                                                                                          | Hidden inventory                       |
| `OBL-031` | Workflow stage/outcome notice                                        | Phase 34                                                           | Deferred with owner                                                                                                      | No generic workflow-event key                                                                                                                                                                                                                                                     | Hidden inventory                       |
| `OBL-032` | Support conversation assigned/replied/SLA/undelivered                | Phase 26                                                           | System notices deferred; human body external                                                                             | Inbound/support owns content and reply state                                                                                                                                                                                                                                      | Hidden inventory                       |
| `OBL-033` | Event registration/ticket/team/fundraiser notice                     | Future Event Hub                                                   | Deferred with owner                                                                                                      | Product occurrence and recipient not fixed                                                                                                                                                                                                                                        | Hidden inventory                       |
| `OBL-034` | Public form/content review/publish/domain change                     | Public-content phases                                              | Deferred with owner                                                                                                      | Exact producer/audience/action required                                                                                                                                                                                                                                           | Hidden inventory                       |
| `OBL-035` | Campaign/newsletter/journey message                                  | Phases 32/34/35                                                    | Human-authored external                                                                                                  | Outside system catalog unless invoking an already-Live system meaning                                                                                                                                                                                                             | Not in Messages                        |
| `OBL-036` | Resend connection/domain/webhook/sender/reply problem                | Phase 17 D10/D15                                                   | `system_message_delivery_needs_attention_v1` Target Live candidate                                                       | One grouped meaningful transition; in-product path independent of email                                                                                                                                                                                                           | Messages after Live                    |
| `OBL-037` | Publication review/change request                                    | Phase 17 D11                                                       | Two Target Live candidates                                                                                               | Exact immutable candidate and independent recipient                                                                                                                                                                                                                               | Messages after Live                    |
| `OBL-038` | Import/export/transfer job completion/action needed                  | Phase 17 D19                                                       | Contextual job state; key deferred                                                                                       | User evidence must prove a distinct attention event                                                                                                                                                                                                                               | Hidden inventory                       |
| `OBL-039` | Eve platform-operator outage/security incident                       | Eve #436 plus Phase 17 email seam                                  | Implementation-blocking deferral: this manifest generation contains zero Eve email keys; Discord remains Eve operational | Eve email is non-dispatchable until its producer enumerates each exact occurrence meaning/fence, a later manifest adds meaning-specific platform keys plus one platform profile, and every key passes its platform proof pack; generic `eve_alert` is forbidden                   | Hidden inventory                       |
| `OBL-040` | SMS STOP/HELP, registration, delivery                                | Later explicit SMS phase                                           | Evidence only; no Phase 17 key/transport                                                                                 | D9 transport-dark launch gate must pass in later phase                                                                                                                                                                                                                            | Not executable; settings evidence only |
| `OBL-041` | Asym customer-account bootstrap/security mail                        | Phase 5 boundary plus future platform identity owner               | Deferred with owner; not an Eve key or v1 platform-recipient branch                                                      | Define exact app-account source occurrence/fence, verified recipient authority, mutually exclusive platform union branch, stable keys, fixed publication/profile, and complete proof packs before intent creation                                                                 | Hidden inventory                       |
| `OBL-042` | Missionary approved gift notification                                | Phases 13/15/21/28 plus 2026-11-30 founder amendment               | `missionary_gift_received_v1` Reserved key                                                                               | Two-tier model: tenant sets event/channel ceiling (default in-app + Resend email ON) → missionary chooses per-event in-app on/off and email immediate/daily summary/off (default immediate); offline check batch grouped into one email; donor anonymity enforced before emission | Coming later                           |
| `OBL-043` | Missionary gift reversal notification                                | Phases 13/21/28 plus 2026-11-30 founder amendment                  | `missionary_gift_reversed_v1` Reserved key                                                                               | Two-tier model (tenant ceiling → missionary per-event in-app on/off + email immediate/daily summary/off); clear Gift reversal label; original gift preserved; donor anonymity enforced; raw bank/processor decline codes stay staff-only                                          | Coming later                           |
| `OBL-044` | Missionary recurring gift paused notification                        | Phases 16/28 plus 2026-11-30 founder amendment                     | `missionary_recurring_paused_v1` Reserved key                                                                            | Two-tier model (tenant ceiling → missionary per-event in-app on/off + email immediate/daily summary/off); calm factual pause copy; donor anonymity enforced; no payment credentials, raw bank details, or automatic outreach tasks                                                | Coming later                           |
| `OBL-045` | Missionary recurring gift canceled notification                      | Phases 16/28 plus 2026-11-30 founder amendment                     | `missionary_recurring_canceled_v1` Reserved key                                                                          | Two-tier model (tenant ceiling → missionary per-event in-app on/off + email immediate/daily summary/off); calm factual cancellation copy; donor anonymity enforced; no payment credentials, raw bank details, or automatic outreach tasks                                         | Coming later                           |

## Explicit Exclusions

The following are intentionally outside the system-message catalog:

- Eve's Discord operational-alert rendering, provider execution, and channel evidence. Eve email is deferred in this manifest generation: it has zero catalog keys and no dispatch path. A later Phase 17 catalog generation must own its platform-scoped fixed contract/publication/compiler, while Phase 6 owns recipient-specific preparation, Resend submission/reconciliation, and communication history.

- Resend connection tests, template tests, delivered canaries, preview renders, and review invitations that are operational rather than a cataloged product occurrence;
- human-authored support replies, newsletters, campaigns, stewardship journeys, missionary personal email, and other correspondence whose meaning is authored by a person;
- inbound email ingestion, mailbox access, thread reconstruction, and human-reply conversation state, owned by Phase 26;
- ordinary recurring payment success, which uses the Phase 7 receipt rather than a duplicate `recurring_success` key;
- per-attempt recurring retry failures and dashboard-only source tasks whose visibility is not a message occurrence (note: missionary terminal recurring misses, pauses, and cancellations are governed by the explicit Reserved keys `KEY-R04`, `KEY-R23`, and `KEY-R24` above under the 2026-11-30 two-tier founder amendment);
- transport-dark SMS execution, Twilio code/credentials/renderer/worker/bindings, and any claim that imported consent makes SMS sendable;
- arbitrary platform/operator alerts that have no named product owner, tenant recipient, or safe action; and
- current family/variant aliases after cutover, except as historical translation evidence.

`refund_started` is an orphan current type pending producer and history proof. It cannot alias `contribution_refund_failed_v1` or any completed-refund key. If no valid occurrence is proved, it is retired honestly rather than made Live by type existence.

## Fresh-Build and Activation Semantics

1. Catalog keys are code-governed and immutable in meaning. A material semantic change creates a successor key.
2. The fresh-build target contains 44 keys after the 2026-11-30 founder amendment: 20 Target Live candidates, 24 Reserved (`KEY-R01`–`KEY-R24`, including `missionary_gift_received_v1`, `missionary_gift_reversed_v1`, `missionary_recurring_paused_v1`, and `missionary_recurring_canceled_v1`), and zero Retired.
3. Database projection or UI presence never makes a key Live. `is_active`, a legacy binding, a published template, a provider template, or a tenant toggle is insufficient.
4. Reserved keys generate no tenant content row, binding, editor, preview, test send, readiness control, Phase 6 intent, provider submission, or product communication history.
5. Target Live candidates also begin Reserved. Activation is per exact catalog/contract generation and requires the complete source, recipient, fact, publication, locale, layout, sender, reply, plan, retention, recovery, migration, security, accessibility, and end-to-end proof bundle.
6. The receipt tracer activates first. No other Target Live key can use the tracer's proof as a substitute for its own producer/recipient/fact/action/step proof pack.
7. Current and immediately prior compatible manifest generations may coexist only for bounded deployment/recovery. Unknown or stale generations fail closed.
8. Retiring a Live key rejects all new intents. An already-prepared/provider-indeterminate item may only reconcile its exact pinned identity under D15; retirement never authorizes rerender or replacement.

## Mechanical Closure Gates

Planning closure means every row found in this dated baseline has a cited disposition. Implementation closure is stricter and must be machine-enforced.

### Required Generated Artifacts

For one recorded code SHA and catalog generation, CI must generate and hash:

- the AST/import graph of every Resend SDK construction/send call and every production `sendEmail` import/caller;
- every Phase 6 product intent producer, scheduled/background sender, Supabase Send Email Hook, provider webhook route, template/binding reader, history writer, and legacy queue row type;
- the expanded 44-key manifest (20 Target Live + 24 Reserved, `KEY-R01`–`KEY-R24`) and generated trigger-binding projection;
- canonical `phase17-runtime-census-closure@1`, containing every discovered
  `RUN-*` row in ascending numeric order as `{row_id, repository_anchor,
  symbol, observed_role, disposition, required_closure}`. `disposition` is one
  required enum value from **Census Row Vocabulary**, never prose, an array, or
  a slash-combined value;
- canonical `phase17-obligation-exclusion-closure@1`, containing every
  contiguous unique `OBL-001`–`OBL-045` row as
  `{row_id, product_meaning, source_owner_anchor, disposition,
  blocker_or_migration_rule, tenant_visibility}` plus every ordered Explicit
  Exclusion entry as `{ordinal, canonical_text}`;
- the direct-send/tooling allow-list, with every entry encoded as
  `{repository_anchor, symbol, allow_list_class, owner, reviewed_at,
  nullable_expires_at, nullable_review_reason, review_trigger}` and exactly one
  of expiry or review reason present;
- per-Target-Live source adapter, migration row, and key-specific proof-pack ids; and
- hashes for this census, the executable manifest, decision traceability, OpenSpec requirements, generated registry projection, and implementation source.

The closure artifact uses one checked-in typed schema, Unicode NFC strings,
ordered arrays, lexicographically ordered object keys, UTF-8 without BOM, and
SHA-256 over the exact canonical JSON bytes. Catalog-generation evidence stores
both its artifact digest and the digest of this census source. CI must reject a
missing, duplicate, reordered, unknown, or multiply assigned runtime-census
disposition and must reject a runtime scan result without one matching typed
row. CI must also reject a missing, duplicate or reordered obligation; a changed
or omitted canonical
field; a missing or extra exclusion; or any source/artifact digest mismatch.
Counting 45 rows without proving their meanings and exclusions does not close
the census.

### Release-Blocking Conditions

The gate fails when any of these is true:

1. an in-scope runtime producer, history writer, scheduled worker, Auth hook, webhook, binding reader, or queue type has no census row;
2. a production producer emits an unknown, Reserved, Retired, or stale-generation key;
3. a product obligation, exclusion, or deferred meaning lacks an owner and explicit disposition;
4. a Target Live key lacks one fully expanded contract, exact trigger binding, current source adapter, migration disposition, or complete proof pack;
5. two keys can emit for one semantic source occurrence without documented mutually exclusive predicates;
6. a Resend SDK construction/send import is reachable outside the approved adapter, or a test/tooling allow-list entry is ownerless, lacks its mandatory review trigger, has neither a current expiry nor an explicit review reason, was not re-approved at the current closure, or is reachable from a production bundle;
7. a tenant/client role can write lifecycle, generated binding, system-default publication, activation proof, or another tenant's row;
8. a Reserved key has any executable/editor/publication/readiness side effect;
9. legacy and governed writers can both send the same semantic occurrence;
10. the census, manifest, traceability matrix, OpenSpec, generated projection, and implementation hashes disagree; or
11. the scan ran against a different SHA than the build without recording and approving the difference.

The closure check is an AST/import-and-registry analysis plus exact source and database tests, not prose grep alone. A legitimate new producer must update the typed registry, census row, owner, tests, and migration disposition in the same change. Suppressing the scanner without a bounded reviewed allow-list entry is a release failure.

## Known Planning Gaps That Must Not Be Misreported

- No Target Live key is implemented or proved by this document.
- The exact implementation-base SHA and generated source hashes do not exist yet.
- The current Supabase custom Send Email Hook does not exist; identity keys remain Reserved.
- The legacy `notification_queue` retirement/migration decision requires implementation-time data inspection.
- `refund_started` producer/history evidence is unresolved.
- Foreign future-phase obligations remain deliberately deferred; this is complete inventory, not speculative implementation.
- Provider delivery, inbox placement, human reading, business completion, and receipt/statement truth remain separate facts.

These gaps are intentional, visible activation blockers—not permission to invent defaults or claim partial readiness.
