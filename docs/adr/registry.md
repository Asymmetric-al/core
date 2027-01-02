# Platform ADR identity registry

Reconciled 2026-09-16 for AL-1861. This registry preserves accepted filenames
and disambiguates numbers; it does not choose product authority by recency or
promote unmerged decisions. Apply the [ADR policy](README.md) and
[document authority guide](../ai/document-authority.md).

## Existing collisions in the merged baseline

At `develop` commit `cf52be5791b07a0bbad272a8fea949bb8e1d0afb` (22 December 2026),
15 numeric identifiers identify 34 different files in the canonical directory. Cite the
exact file below, including its subject. An older ruling committed later is not
a supersession of a different subject with the same number.

| Recorded number | Exact canonical file                                                                                                                                   | Subject                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| 0025            | [0025-eve-retention-replay-lifecycle.md](./0025-eve-retention-replay-lifecycle.md)                                                                     | Eve retention and replay lifecycle                                                |
| 0025            | [0025-producer-owned-protected-actions.md](./0025-producer-owned-protected-actions.md)                                                                 | Producer-owned protected actions                                                  |
| 0026            | [0026-contract-bounded-delivery-plans.md](./0026-contract-bounded-delivery-plans.md)                                                                   | Contract-bounded Delivery Plans                                                   |
| 0026            | [0026-public-website-surface-in-donor-app.md](./0026-public-website-surface-in-donor-app.md)                                                           | Public Website is a surface in `apps/donor`, `apps/web` reserved                  |
| 0027            | [0027-eve-admin-auth-session-ownership.md](./0027-eve-admin-auth-session-ownership.md)                                                                 | Bind Eve sessions to verified admin or service identity                           |
| 0027            | [0027-one-notification-presentation-and-engagement-model.md](./0027-one-notification-presentation-and-engagement-model.md)                             | One notification presentation and engagement model                                |
| 0027            | [0027-transport-agnostic-public-content-reader.md](./0027-transport-agnostic-public-content-reader.md)                                                 | Transport-agnostic reader, single Payload read in admin, availability seam        |
| 0028            | [0028-defense-in-depth-public-isolation.md](./0028-defense-in-depth-public-isolation.md)                                                               | Defense-in-depth public isolation                                                 |
| 0028            | [0028-eve-admin-workspace-operations-shell.md](./0028-eve-admin-workspace-operations-shell.md)                                                         | Make the Eve admin workspace operations-first                                     |
| 0028            | [0028-sms-evidence-governance-transport-unavailable.md](./0028-sms-evidence-governance-transport-unavailable.md)                                       | SMS evidence governance with transport unavailable                                |
| 0029            | [0029-eve-admin-mount-global-panel.md](./0029-eve-admin-mount-global-panel.md)                                                                         | Mount Eve as a data-minimizing global admin panel                                 |
| 0029            | [0029-reference-not-copy-cms-operational.md](./0029-reference-not-copy-cms-operational.md)                                                             | Reference-not-copy CMS↔operational, operational-wins on drift                     |
| 0029            | [0029-tenant-owned-resend-and-composed-delivery-identities.md](./0029-tenant-owned-resend-and-composed-delivery-identities.md)                         | Tenant-owned Resend and composed delivery identities                              |
| 0030            | [0030-canonical-message-document-and-presentation-dependencies.md](./0030-canonical-message-document-and-presentation-dependencies.md)                 | Canonical message document and immutable presentation dependencies                |
| 0030            | [0030-eve-sandbox-engineering-worker.md](./0030-eve-sandbox-engineering-worker.md)                                                                     | Contain Eve engineering work in a governed sandbox                                |
| 0030            | [0030-function-level-tagged-caching-publish-signal.md](./0030-function-level-tagged-caching-publish-signal.md)                                         | Function-level tagged caching + cross-app publish signal, no route-segment config |
| 0032            | [0032-eve-autonomous-pr-operator.md](./0032-eve-autonomous-pr-operator.md)                                                                             | Use an issue-first governed GitHub operator for Eve                               |
| 0032            | [0032-immutable-prepared-message-and-whole-message-recovery.md](./0032-immutable-prepared-message-and-whole-message-recovery.md)                       | Immutable prepared message and whole-message recovery                             |
| 0033            | [0033-canonical-generated-document-authorities-and-clean-cutover.md](./0033-canonical-generated-document-authorities-and-clean-cutover.md)             | Canonical generated-document authorities and clean cutover                        |
| 0033            | [0033-eve-strict-auto-merge-policy.md](./0033-eve-strict-auto-merge-policy.md)                                                                         | Require a complete fail-closed proof before Eve merges                            |
| 0034            | [0034-eve-subagent-catalog-shared-run-context.md](./0034-eve-subagent-catalog-shared-run-context.md)                                                   | Use declared Eve specialists and append-only shared run context                   |
| 0034            | [0034-evidence-qualified-renderer-and-canonical-pdf-profiles.md](./0034-evidence-qualified-renderer-and-canonical-pdf-profiles.md)                     | Evidence-qualified renderer and canonical PDF profiles                            |
| 0035            | [0035-eve-dynamic-workflow-orchestration.md](./0035-eve-dynamic-workflow-orchestration.md)                                                             | Gate Eve dynamic workflows with typed plans and continuous policy                 |
| 0035            | [0035-structured-document-authoring-and-approved-data-views.md](./0035-structured-document-authoring-and-approved-data-views.md)                       | Structured document authoring and Approved Data Views                             |
| 0036            | [0036-code-owned-jurisdiction-packs-and-document-identities.md](./0036-code-owned-jurisdiction-packs-and-document-identities.md)                       | Code-owned jurisdiction packs and document identities                             |
| 0036            | [0036-eve-engineering-health-monitors.md](./0036-eve-engineering-health-monitors.md)                                                                   | Run Eve engineering monitors through an app-owned leased registry                 |
| 0037            | [0037-eve-email-discord-notifications.md](./0037-eve-email-discord-notifications.md)                                                                   | Deliver Eve operator notifications from durable safe envelopes                    |
| 0037            | [0037-scanner-safe-exact-artifact-access.md](./0037-scanner-safe-exact-artifact-access.md)                                                             | Scanner-resistant exact-artifact access                                           |
| 0038            | [0038-eve-final-launch-readiness.md](./0038-eve-final-launch-readiness.md)                                                                             | Gate Eve activation with immutable target-bound evidence                          |
| 0038            | [0038-purpose-owned-records-schedules-and-verified-disposal.md](./0038-purpose-owned-records-schedules-and-verified-disposal.md)                       | Purpose-owned records schedules and verified disposal                             |
| 0118            | [0118-gift-processing-fee-policy-lives-in-core.md](./0118-gift-processing-fee-policy-lives-in-core.md)                                                 | Gift processing-fee policy lives in Core                                          |
| 0118            | [0118-typed-public-ministry-pages-and-explicit-contributor-assignments.md](./0118-typed-public-ministry-pages-and-explicit-contributor-assignments.md) | Typed public ministry pages and contributor assignments                           |
| 0120            | [0120-family-certified-public-page-presentation-profiles.md](./0120-family-certified-public-page-presentation-profiles.md)                             | Family-certified public page presentation profiles                                |
| 0120            | [0120-graphql-gift-engagement-command-adapters.md](./0120-graphql-gift-engagement-command-adapters.md)                                                 | GraphQL Gift and engagement adapters; endpoint retired 11 December 2026           |

## Earlier Eve renames

Eve runtime foundation moved from 0026 (and a temporary colliding 0031) to
[0062-eve-standalone-runtime-foundation.md](./0062-eve-standalone-runtime-foundation.md)
in commit `95b40f1301398a6253be904ae5cc9bbae187f644` on 2026-07-31.
Eve GitHub review moved to
[0063-eve-github-read-review-path.md](./0063-eve-github-read-review-path.md)
in commit `63ace7583e9d01acf8f342ed74d1857886c573bc` on 2026-08-01. Existing Eve references now link these exact records;
they do not refer to the communication-history or Delivery Plan records that
occupy the old numbers. These are documented earlier renames, not new renumbering.

## Pending branch collisions observed 2026-09-16

Both collisions seen on that date are settled: 0118 (gift processing-fee policy,
first proposed in PR 1329) and 0120 (GraphQL gift engagement adapters, PR 1331)
are now accepted records that kept their numbers, and both pairs are in the
table above. Never reinterpret a Phase 22 reference as a fee-policy or GraphQL
decision because the number happens to match.

Feature-scoped `ADR-CD-*` and Support ADRs have their own directory-qualified
namespaces. They are not collisions in the platform series; still use complete
links across contexts.

## Accepted addition — 2026-09-23

[0206-immutable-posted-financial-facts-and-owner-operational-state.md](0206-immutable-posted-financial-facts-and-owner-operational-state.md)
records the founder's C-02 ruling: separate owner-controlled operational records,
with complete posted financial-row immutability and joined projections. The
canonical directory ended at 0205 before this addition, and the pending
collision register contained no 0206 record. This accepted addition does not renumber earlier ADRs
or claim implementation; C-01's correction-approval question was subsequently
settled (`one_approver` default, [AL-2896](https://github.com/Asymmetric-al/core/issues/2896),
[ADR-0245](0245-unified-supporter-portal-and-production-saas-readiness-seams.md)).

## Accepted Phase 2 foundation records — AL-481

- [0207-site-before-ledger-with-locale-and-currency-facets.md](0207-site-before-ledger-with-locale-and-currency-facets.md) records the settled Site presentation/attribution foundation and its explicit owner amendments.
- [0208-currency-aware-minor-units.md](0208-currency-aware-minor-units.md) records the settled checked minor-unit and metadata-authority contract.

The canonical directory ended at 0206 before these additions; neither 0207 nor
0208 appeared in the pending-collision register. These platform records preserve
existing identities and record accepted target intent, not implementation or
activation evidence. Source issue: [AL-481](https://github.com/Asymmetric-al/core/issues/481).

## Accepted Phase 3 foundation records — AL-490

- [0209-static-field-policies-and-subtract-only-projection.md](0209-static-field-policies-and-subtract-only-projection.md) is Phase 3 ADR-A: static field-only policy and subtract-only conditional/row resolution.
- [0210-code-authoritative-capability-foundation.md](0210-code-authoritative-capability-foundation.md) is Phase 3 ADR-B: code authority, read-only inspection and future-additive deferred tables.
- [0211-distinct-human-approval-for-projection-widening.md](0211-distinct-human-approval-for-projection-widening.md) is Phase 3 ADR-C: mandatory distinct-human widening approval and immediate narrowing, independent of financial approval mode.
- [0212-one-export-policy-and-shared-csv-safe-cell.md](0212-one-export-policy-and-shared-csv-safe-cell.md) is Phase 3 ADR-D: exportable authority and one shared csvSafeCell.

The canonical directory ended at 0208 before these additions; numbers 0209–0212
were absent from both the directory and pending-collision register. Existing
identities are preserved. These records document accepted planning intent, not
runtime implementation. Source: [AL-490](https://github.com/Asymmetric-al/core/issues/490)
and the [amended Phase 3 PRD](../prds/sitestacker-parity/phase-03-minimum-permission-role-scoped-projection-foundation.md).

## Accepted Phase 4 foundation records — AL-504

- [0213-profile-claim-anchor-and-reserved-person-foundation.md](0213-profile-claim-anchor-and-reserved-person-foundation.md) records the profile claim anchor, separate historical proof/current access and reserved typed person migration target.
- [0214-path2-tenant-isolation-with-shared-native-credential.md](0214-path2-tenant-isolation-with-shared-native-credential.md) records Path 2 isolation with a separate, non-authorizing native login for each donor account.
- [0215-guest-attribution-exact-claim-proof-and-current-access.md](0215-guest-attribution-exact-claim-proof-and-current-access.md) records quiet guest attribution, exact fresh claim proof and current source admission with native G01/provider gates outstanding.
- [0216-non-destructive-source-governed-replayable-donor-merge.md](0216-non-destructive-source-governed-replayable-donor-merge.md) records source-approved mutable repairs, frozen history and governed replayable Undo.

The directory ended at 0212 before these additions. Numbers 0213–0216 were absent
from both the directory and pending-collision register; existing accepted records
are preserved. These are accepted target decisions under
[AL-504](https://github.com/Asymmetric-al/core/issues/504) and the
[current Phase 4 owner PRD](../prds/sitestacker-parity/phase-04-identity-account-claiming-foundation.md),
not implementation, native/provider qualification or activation evidence.

## Accepted Phase 6 foundation records — AL-551

- [0217: Asym-owned canonical communication header and typed detail](0217-canonical-communication-header-and-typed-detail.md)
- [0218: Capture communication by construction at the sole email gateway](0218-capture-at-the-sole-email-gateway.md)
- [0219: Delivery attaches through exact scoped identity and quarantine](0219-delivery-attachment-and-scoped-quarantine.md)
- [0220: Freeze the actual send-time consent evaluation](0220-freeze-the-send-time-consent-evaluation.md)
- [0221: Keep bounded payload ownership behind one communication spine](0221-bounded-payload-owners-and-one-communication-spine.md)
- [0222: Synchronous delivery ingestion with durable reconciliation](0222-synchronous-ingestion-and-durable-reconciliation.md)
- [0223: Irreversible communication redaction and retention classes](0223-irreversible-communication-redaction-and-retention.md)

The canonical directory ended at 0216 before allocation. Numbers 0217–0223
were absent from the directory and inspected pending-collision register; existing
accepted identities remain unchanged. These seven records map one-to-one to
current Phase 6 F1–F7 under [AL-551](https://github.com/Asymmetric-al/core/issues/551)
and its October 8 owner reconciliation. Phase 17 ADRs are supporting owners,
not substitutes. Acceptance records target intent, not runtime or activation.

## Accepted CRM, CMS and database foundation records — AL-2688

These sixteen records state the decisions that section 14 of the
[CRM, CMS and database plan](../audits/core-crm-cms-database-target-architecture.md#14-required-future-documentation-decisions)
lists as new, and the Stripe Connect topology record that ADR-0011 calls missing.

Authority, lanes and environments:

- [0224: Human server work runs on the caller's token, and governed writes are SQL commands](0224-caller-token-server-lanes-and-sql-commands.md) (amended 2026-12-25 for agents outside the app)
- [0225: One database role per runtime, and one migration owner per schema](0225-database-roles-per-runtime.md)
- [0226: One release job per environment, an environment marker, and repair rather than reset](0226-one-release-job-environment-marker-and-repair-not-reset.md)
- [0227: One policy pattern, one selected assignment, and how each surface carries the tenant](0227-one-policy-pattern-and-the-carried-tenant.md)
- [0228: Platform operators, the one script that lists them, and support grants as their own request context](0228-platform-operators-and-support-grants.md)

Publishing, operational content and media:

- [0229: Publishing copies pages into immutable Core releases through two commands, and the public reads only those](0229-per-page-releases-and-two-publish-commands.md)
- [0230: Missionary updates and self-edited profile content are operational records, not CMS documents](0230-missionary-updates-and-profile-content-are-operational.md)
- [0231: Core holds media bytes in private custody, and whether a use is live is derived on every request](0231-core-media-custody-and-derived-live-use.md)
- [0232: A partners-only update is readable by approved partners of that missionary](0232-partners-only-update-audience.md)

Money:

- [0233: Each money effect has its own identity, claimed work holds a lease, and provider retries stop at the provider's window](0233-money-effect-identities-lease-and-provider-retry-window.md)
- [0234: Stripe Connect direct charges on tenant-owned connected accounts, one binding per Legal Entity](0234-stripe-connect-direct-charges-on-tenant-owned-accounts.md)
- [0235: Payment-account onboarding, the binding lifecycle, and dispute handling](0235-payment-account-onboarding-binding-lifecycle-and-disputes.md)
- [0236: Public giving is guarded by a Postgres rate limit and a server-verified bot challenge](0236-abuse-controls-on-public-giving.md)
- [0237: Funds and ministry assignments are the interim giving targets, each carrying one Legal Entity, until Designations exist](0237-funds-and-ministry-assignments-as-interim-giving-targets.md)

The assistant and the person lifecycle:

- [0238: An AI assistant has no lane of its own; it acts on the token and tenant of the person it serves](0238-ai-assistance-has-no-lane-of-its-own.md) (amended 2026-12-25: an agent outside the app proves itself with its own credential)
- [0239: A tenant's erasure of a person stops at that tenant; closing an account is the person's own act](0239-tenant-erasure-is-distinct-from-account-closure.md)

The canonical directory ended at 0223 before allocation. Numbers 0224–0239 were
absent from the directory, the pending-collision register and the open pull
requests inspected on 2026-11-17; existing accepted identities are unchanged.
The owner's instruction of 17 November 2026 to implement the whole plan is the
ratifying instruction. Where a record rests on a plan section 15.1 default, its
status line says so; such a default is recorded as taken, not as an owner ruling.
ADR-0234 writes down Phase 13 D1 and makes no new topology decision. Acceptance
records target intent, not implementation: the
[implementation record](../audits/core-crm-cms-database-implementation-record.md)
says what exists, and the OpenSpec change `build-crm-cms-database-foundation`
carries the work packages.

## Accepted Agent-First platform architecture record — AL-2898

- [0240: Agents as First-Class Users — Remote MCP Server, Agent-Native CLI, Dual AI Provisioning, and Risk-Tiered Configurable Autonomy](0240-agents-as-first-class-users-mcp-cli-and-risk-tiered-autonomy.md) (amended 2026-11-30 for 100% tenant-owned home-domain routing and Ruling 9 fresh-proof / lean OAuth 2.1 alignment, and 2026-12-25 for stored agent credentials)

The canonical directory ended at 0239 before allocation. Number 0240 was absent
from the directory, the pending-collision register, and the open pull requests
inspected on 2026-11-30; existing accepted identities are unchanged. This
founder ruling reconciles `ADR-0238` and `ADR-0099`, amends
`platform-product-intent`, `platform-boundaries`, `platform-surfaces`, and
roadmap Phases 31 and 40, and records accepted target intent rather than
runtime implementation. Tracking issue:
[AL-2898](https://github.com/Asymmetric-al/core/issues/2898).

## Accepted Round 2 platform architecture & production-readiness records — 2026-11-30

- [0241: Product Eve is strictly an internal Asym platform-operator engineering bot](0241-eve-is-strictly-internal-platform-operator-engineering-bot.md) ([AL-2910](https://github.com/Asymmetric-al/core/issues/2910))
- [0242: Epistle-style Party-keyed Ministry Update partner access and privacy controls](0242-epistle-style-party-keyed-ministry-update-access.md) ([AL-2911](https://github.com/Asymmetric-al/core/issues/2911))
- [0243: Declarative Web Studio and Unified Tenant Brand Theming across Donor and Missionary Dashboards](0243-declarative-web-studio-and-unified-tenant-brand-theming.md) ([AL-2912](https://github.com/Asymmetric-al/core/issues/2912))
- [0244: Managed verified-domain email sending alongside BYO-Resend, and native mobile for Phase 39 field offline](0244-managed-verified-domain-email-and-native-mobile-field-offline.md) ([AL-2913](https://github.com/Asymmetric-al/core/issues/2913))
- [0245: Unified Supporter Portal, Roadmap Decouplings, Starter Finance Role, and Commercial Production Readiness Seams (Phases 45–48)](0245-unified-supporter-portal-and-production-saas-readiness-seams.md) ([AL-2914](https://github.com/Asymmetric-al/core/issues/2914))

The canonical directory ended at 0240 before allocation. Numbers 0241–0245 were
absent from the directory, the pending-collision register, and open pull
requests inspected on 2026-11-30; existing accepted identities remain unchanged.
These founder rulings record accepted target product and architectural intent,
not runtime implementation or activation evidence.

## Accepted books-of-record decision — AL-3551

- [0246: Each Legal Entity chooses where its books live, and Core can keep them](0246-native-nonprofit-fund-accounting-ledger.md) ([AL-3551](https://github.com/Asymmetric-al/core/issues/3551))

The canonical directory ended at 0245 before allocation. Number 0246 was absent
from the directory on `develop`, from the pending-collision register, and from
the open pull requests inspected on 2026-12-22; existing accepted identities are
unchanged. The record amends 0007, 0043, 0044, 0045, 0051, 0052, 0059, 0061, 0090,
0099, 0100, 0102, 0103, 0109, 0110, 0112 and 0239 in the clauses it names. It records
accepted target intent, not runtime implementation.

## Accepted Phase 9 party-model topology record — AL-605

- [0247: Party-model topology for CRM depth](0247-party-model-topology-for-crm-depth.md) ([AL-605](https://github.com/Asymmetric-al/core/issues/605))

The canonical directory ended at 0246 before allocation. Number 0247 was absent
from the directory on `develop` and from the pending-collision register;
existing accepted identities are unchanged. This record absorbs Phase 9 launch
ADR candidates 1, 2, 3, 5, 7, and 8 into one decision record, records the
28 December 2026 owner ruling on unknown `party_kind` (`NULL`), and links
existing ADRs rather than re-deciding them. It records accepted target intent,
not runtime implementation.

## Accepted online-giving recipe record — AL-1040

- [0248: Balanced journal entries are the standard recipe for online giving](0248-journal-entries-are-the-standard-recipe-for-online-giving.md) ([AL-1040](https://github.com/Asymmetric-al/core/issues/1040))

The canonical directory ended at 0247 before allocation. Number 0248 was absent
from the directory on `develop`, from the pending-collision register, and from
the open pull requests inspected on 2027-01-02; existing accepted identities are
unchanged. The record amends 0046, 0048 and 0049 in the clauses it names. It
records accepted target intent, not runtime implementation.
